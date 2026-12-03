Agent Insight AutoGen Trace adapter

Install the platform-provided wheel in the MAS Python environment. No platform
source checkout is required. This package has not been published to PyPI.
Set AGENT_INSIGHT_TRACE_ENDPOINT and AGENT_INSIGHT_API_KEY in the MAS working
directory .env. Copy the full project OTLP Trace endpoint from the installation
page. For a legacy deployment, AGENT_INSIGHT_URL still selects its original
Trace endpoint when AGENT_INSIGHT_TRACE_ENDPOINT is unset.
Import AssistantAgent and AutoGenTrace; keep existing Agent construction
statements. Use async with AutoGenTrace.from_env() as insight around the application
run block, then call insight.run()/run_stream(). Exit automatically flushes Trace
and closes only SDK-owned resources. Long-lived services keep one context open
for their application lifetime, and await all runs before leaving it.
Custom Agents can use insight.agent(OfficialAgent, ...).

AssistantAgent is a factory alias for create_assistant_agent, not a subclassable
Agent class. The existing factory, insight.agent and explicit close/aclose APIs
remain available. Keep the official
class for subclassing, isinstance or load_component. The MAS retains ownership
of model clients, including shared clients.

The SDK uses AutoGen native OTel spans and official tool events. Public interface
wrappers supplement task/Agent boundaries, model input/output, tokens and execution
association. No AutoGen source changes or global method patches are performed.
Observation faults log warnings without replacing business exceptions or results.
Standard OTel ERROR indicates failure. Cancelled tasks use ERROR with
error.type=CancelledError and appear as interrupted; no private status field is added.

Use contextlib.aclosing around run_stream when ending iteration early, in the same
asyncio task. Per-run cancellation is independent of caller tokens; a caller token
can still cancel the run. Custom tools and clients must honor cancellation.

Verified framework versions: 0.4.9, 0.5.7, 0.6.2, 0.7.5. Other versions in the
supported dependency range are not automatically certified. Python >=3.10 is
required for the SDK; wheel building requires Python >=3.11, venv, and access to a Python package index.

Install the demo extra with a matching autogen-ext version to run the free local
Replay demo command: agent-insight-autogen-demo.
Build the SDK with node deploy/collectors/build-autogen.mjs <distribution directory>.
The command registers the wheel and its install manifest in the existing
client distribution. The Web installation page shows the wheel when it is
available in the configured distribution. This is a standalone Trace package.
