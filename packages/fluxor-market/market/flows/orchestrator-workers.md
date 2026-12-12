# Orchestrator and workers

A first step decides what the parts are, workers each take one, and a last step puts the results together. Use it when the parts cannot be known in advance.

1. **Split the work.** Split the request into two independent assignments with inputs and outcomes.
2. **Do one part.** Complete the first assignment and record its result.
3. **Do the other part.** Complete the second assignment and record its result.
4. **Put it together.** Combine both outputs and check them against the request.
