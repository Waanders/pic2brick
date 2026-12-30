import io
import json
import time

import httpx
import pytest
from fastapi.testclient import TestClient
from PIL import Image

from helpers import cells_from_ldr
from pic2brick.errors import PipelineError
from pic2brick.providers import MockProvider, TripoProvider, make_provider, sample_glb
from pic2brick.server import create_app


def photo(size=(300, 300), fmt="JPEG", **kw):
    b = io.BytesIO()
    Image.new("RGB", size, (200, 30, 30)).save(b, fmt, **kw)
    return b.getvalue()


def wait(client, job_id):
    for _ in range(600):
        s = client.get(f"/api/jobs/{job_id}").json()
        if s["state"] in ("done", "failed"):
            return s
        time.sleep(0.05)
    raise AssertionError("job did not finish")


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(MockProvider(delay=0.05), tmp_path / "jobs", tmp_path / "none"))


def test_photo_to_downloads(client):
    r = client.post("/api/jobs", files={"photo": ("a.jpg", photo())}, data={"size": 16, "hollow": "true"})
    assert r.status_code == 202
    j = r.json()["id"]
    s = wait(client, j)
    assert s["state"] == "done" and s["demo"] is True
    assert client.get(f"/api/jobs/{j}/mesh.glb").content[:4] == b"glTF"
    res = client.get(f"/api/jobs/{j}/result.json").json()
    assert res["options"]["hollow"] is True
    assert len(cells_from_ldr(client.get(f"/api/jobs/{j}/model.ldr").text)) == res["stats"]["cells"]
    assert "brick-model-parts.csv" in client.get(f"/api/jobs/{j}/parts.csv").headers["content-disposition"]
    # Rebuild reuses the mesh with other settings.
    k = client.post(f"/api/jobs/{j}/rebuild", json={"size": 20, "yaw": 90}).json()["id"]
    assert wait(client, k)["state"] == "done"
    assert client.get(f"/api/jobs/{k}/result.json").json()["options"]["size"] == 20


def test_jobs_survive_a_restart(tmp_path):
    a = TestClient(create_app(MockProvider(0), tmp_path, tmp_path / "none"))
    j = a.post("/api/jobs", data={"sample": "duck", "size": 16}).json()["id"]
    wait(a, j)
    b = TestClient(create_app(MockProvider(0), tmp_path, tmp_path / "none"))
    assert b.get(f"/api/jobs/{j}").json()["state"] == "done"


@pytest.mark.parametrize("files,data,code,text", [
    ({}, {}, 400, "Choose a photo"),
    ({"photo": ("a.jpg", b"hello")}, {}, 400, "not a readable"),
    ({"photo": ("a.jpg", photo((40, 40)))}, {}, 400, "too small"),
    ({"photo": ("a.jpg", b"0" * 20_000_001)}, {}, 413, "larger than"),
    ({"photo": ("a.jpg", photo())}, {"size": 500}, 422, ""),
    ({}, {"sample": "../../etc/passwd"}, 400, "Unknown sample"),
])
def test_bad_requests(client, files, data, code, text):
    r = client.post("/api/jobs", files=files, data=data)
    assert r.status_code == code and text in r.text


def test_unknown_jobs_and_files(client):
    assert client.get("/api/jobs/nope").status_code == 404
    j = client.post("/api/jobs", data={"sample": "duck", "size": 16}).json()["id"]
    wait(client, j)
    assert client.get(f"/api/jobs/{j}/state.json").status_code == 404


def test_metadata_is_dropped(tmp_path):
    seen = {}

    class Spy(MockProvider):
        def image_to_mesh(self, image, progress):
            seen["exif"] = dict(Image.open(image).getexif())
            return sample_glb("duck")
    exif = Image.Exif()
    exif[271] = "SecretCam"
    c = TestClient(create_app(Spy(), tmp_path, tmp_path / "none"))
    wait(c, c.post("/api/jobs", files={"photo": ("a.jpg", photo(exif=exif))}, data={"size": 16}).json()["id"])
    assert seen["exif"] == {}


def test_failures_are_reported_and_details_stay_in_the_log(tmp_path):
    class Bad(MockProvider):
        def image_to_mesh(self, image, progress):
            raise self.error
    p = Bad()
    c = TestClient(create_app(p, tmp_path, tmp_path / "none"))
    for error, text in ((PipelineError("no credits"), "no credits"), (RuntimeError("secret path"), "Something went wrong")):
        p.error = error
        s = wait(c, c.post("/api/jobs", files={"photo": ("a.jpg", photo())}).json()["id"])
        assert s["state"] == "failed" and text in s["error"] and "secret" not in s["error"]


# -- Tripo, against a fake server that follows the documented responses --------------

class FakeTripo:
    def __init__(self, statuses=None, create=None):
        self.requests, self.create = [], create
        self.statuses = statuses or [{"status": "queued"}, {"status": "running", "progress": 40}, {"status": "running"},
                                     {"status": "success", "progress": 100,
                                      "output": {"model_url": "https://cdn.example/m.glb"}}]

    def __call__(self, req: httpx.Request) -> httpx.Response:
        self.requests.append(req)
        ok = lambda d: httpx.Response(200, json={"code": 0, "data": d})
        if req.url.path == "/v3/files":
            return ok({"file_token": "file_abc"})
        if req.url.path == "/v3/generation/image-to-model":
            return self.create.pop(0) if self.create else ok({"task_id": "t1"})
        if req.url.path == "/v3/tasks/t1":
            s = self.statuses.pop(0)
            return s if isinstance(s, httpx.Response) else ok(s)
        return httpx.Response(200, content=sample_glb("duck"))


def tripo(fake, **kw):
    return TripoProvider("KEY-123", poll=0, transport=httpx.MockTransport(fake), **kw)


def test_tripo_happy_path(tmp_path):
    (tmp_path / "p.jpg").write_bytes(photo())
    fake, seen = FakeTripo(), []
    assert tripo(fake).image_to_mesh(tmp_path / "p.jpg", lambda l, f: seen.append(f))[:4] == b"glTF"
    body = json.loads(fake.requests[1].content)
    assert body["input"] == "file_abc" and body["model"] == "v3.5-20261108" and body["texture"] is True
    assert all(r.headers["authorization"] == "Bearer KEY-123" for r in fake.requests[:-1])
    assert "authorization" not in fake.requests[-1].headers  # the CDN never sees the key
    assert max(seen) <= 1


def err(status, code, message="x"):
    return httpx.Response(status, json={"code": code, "status": "error", "message": message})


@pytest.mark.parametrize("fake,text,creates", [
    (FakeTripo(create=[err(403, 2010)]), "credits", 1),
    (FakeTripo(create=[err(401, 1002)]), "TRIPO_API_KEY", 1),
    (FakeTripo(create=[err(500, 1000)]), "HTTP 500", 1),  # may already be billed: never retried
    (FakeTripo(statuses=[{"status": "failed", "error_message": "blurry"}]), "blurry", 1),
])
def test_tripo_errors(tmp_path, fake, text, creates):
    (tmp_path / "p.jpg").write_bytes(photo())
    with pytest.raises(PipelineError, match=text) as e:
        tripo(fake).image_to_mesh(tmp_path / "p.jpg", lambda l, f: None)
    assert "KEY-123" not in str(e.value)
    assert sum(r.url.path.endswith("image-to-model") for r in fake.requests) == creates


def test_tripo_retries_what_is_safe(tmp_path):
    (tmp_path / "p.jpg").write_bytes(photo())
    fake = FakeTripo(create=[err(429, 2000)])
    fake.statuses.insert(1, err(503, 1008))
    assert tripo(fake).image_to_mesh(tmp_path / "p.jpg", lambda l, f: None)


def test_tripo_gives_up_on_a_stuck_task(tmp_path):
    (tmp_path / "p.jpg").write_bytes(photo())
    with pytest.raises(PipelineError, match="did not finish"):
        tripo(FakeTripo(statuses=[{"status": "unknown"}] * 9), timeout=-1).image_to_mesh(tmp_path / "p.jpg", lambda l, f: None)


def test_provider_choice():
    assert make_provider({}).name == "mock"
    assert make_provider({"TRIPO_API_KEY": "k"}).name == "tripo"
    assert make_provider({"TRIPO_API_KEY": "k", "PIC2BRICK_PROVIDER": "mock"}).name == "mock"
    with pytest.raises(RuntimeError, match="TRIPO_API_KEY"):
        make_provider({"PIC2BRICK_PROVIDER": "tripo"})


def test_key_is_never_served(tmp_path):
    c = TestClient(create_app(tripo(FakeTripo()), tmp_path, tmp_path / "none"))
    j = c.post("/api/jobs", files={"photo": ("a.jpg", photo())}, data={"size": 16}).json()["id"]
    assert wait(c, j)["state"] == "done"
    for url in ("/api/config", f"/api/jobs/{j}", f"/api/jobs/{j}/result.json", "/openapi.json"):
        assert "KEY-123" not in c.get(url).text
