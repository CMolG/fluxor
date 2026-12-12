# officium-usage-midrun: Report the Spend While You Run

Nothing to do: this hook reports the session's spend to Officium mid-run, for a spend cap, and each time a checkpoint is completed, so a session that dies later still leaves its usage. Without hooks the report is sent at each Stop.
