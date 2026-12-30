/** A failure with a message that is safe and useful to show to the user. */
export class PipelineError extends Error {
  override name = "PipelineError";
}
