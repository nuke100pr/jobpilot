# The resume tailor may not invent

A tailored resume that claims a skill the candidate does not have is worse than no tailoring.

## Decision
- The master resume is structured JSON with an id per bullet.
- The model must return bullets that each reference a `sourceId`.
- `checkTailoredResume()` rejects bullets with no source, a source used twice, numbers not in the source bullet, or capitalized terms (technologies, names) that appear nowhere in the resume.
- On violations the model gets one corrective retry listing the problems; anything still wrong is replaced with the original wording, and the UI says how many bullets were reset.

## Trade-offs
- The capitalized-term check is a heuristic and can flag a harmless rephrase. The fallback (original wording) is always safe.
- Asking a model not to invent is not the same as checking that it did not.
