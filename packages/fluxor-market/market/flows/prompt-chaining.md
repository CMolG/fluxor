# Prompt chaining

Split a task into fixed steps where each model call works on the result of the last. Use it when the task has a clear order and every step is easier on its own.

1. **Draft.** Write a first version that answers the request.
2. **Improve.** Check the draft against the request and repair any gaps.
3. **Format.** Put the improved draft in the requested format.
