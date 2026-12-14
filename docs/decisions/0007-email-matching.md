# Matching emails to applications

The hard case: two open applications at Razorpay (Associate Engineer and SDE) and an email that only says "please complete this assessment".

## Options
1. **Ask a model which application it is.** Flexible, but confidently wrong in exactly the ambiguous cases, and a model call per email.
2. **Rules only.** Predictable; misses obvious matches when the email names the role.
3. **Scored clues + threshold + margin + human review (chosen).**

## Decision
The model only extracts facts (company, role, ids, links, dates). Matching is deterministic code in `packages/core/src/matching.ts`:
- candidates are applications sharing any clue in `match_signals`, plus same-company applications;
- each candidate earns points per clue: same thread 100, job id 100, known link 80, title similarity up to 55, only open application at the company 50, confirmation within 30 minutes of "mark applied" 30, known sender 20, same company 10;
- it auto-links only if the best score is **≥ 60 and beats the runner-up by ≥ 30**.

## Why a margin
"Razorpay" matches both applications equally. A high score that two candidates share is not evidence. The margin turns "strong but tied" into a question for the user.

## Learning
When an email is linked (automatically or by the user), its thread id, personal sender address and links become signals for that application. Generic senders (`careers@`, `no-reply@`) are never learned, because they serve every role at a company. After one answer, the rest of the conversation links on its own.

## Found in testing
The end-to-end suite showed that an exact title match plus company scored 50 with a title weight of 40, under the threshold, so a clearly named role went to review. The weight became 55: an exact title now clears the threshold, while two applications with the same title still tie and go to review.
