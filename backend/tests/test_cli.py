import json

from pic2brick.cli import main
from pic2brick.export import parse_ldr


def test_cli_writes_all_outputs(tmp_path, capsys):
    assert main(["tee", "-o", str(tmp_path), "--size", "16"]) == 0
    res = json.loads((tmp_path / "tee.json").read_text())
    assert len(parse_ldr((tmp_path / "tee.ldr").read_text())) == res["stats"]["pieces"]
    assert (tmp_path / "tee.csv").exists()
    assert "one connected piece" in capsys.readouterr().out


def test_cli_reports_errors(tmp_path, capsys):
    assert main([str(tmp_path / "nope.glb")]) == 1
    assert "not found" in capsys.readouterr().err
