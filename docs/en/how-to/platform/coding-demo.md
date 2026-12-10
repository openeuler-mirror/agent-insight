# Run the Coding Agent demo

Open the demo from Quickstart or at `/demo/coding`. Connect a device with OpenCode, collect a trace, and select an analysis model in the model registry. Use a current device client that supports `coding-demo.run`. Acceptance runs inside a host-level sandbox: macOS uses `sandbox-exec` and Linux uses `bwrap`. When the host sandbox or the Node permission model is unavailable, the client does not advertise `coding-demo.run`, so that device is not offered in the wizard.

1. Select a device, create a session, and run the environment checks.
2. Reproduce the sample order service's stock, amount, date, and pagination failures.
3. Run the first repair and inspect acceptance results and the trace. The baseline Skill limits the repair to the amount module.
4. Run diagnosis and publish the improved Skill.
5. Run the second repair and compare failures, tokens, duration, and the Skill versions.

Repairs use the device's OpenCode model, and diagnosis uses the platform's analysis model. Download the starter project, reference solution, and both Skills from the demo page. The device runs in a dedicated workspace and verifies against the original tests delivered by the server.

Reset keeps traces and run history by default. To delete traces, select the option and confirm. The platform checks stored device receipts before deletion, so there is no need to refresh the page. If a receipt or trace index has yet to arrive, retry when it is available. Reset only deletes traces linked to the current session.
