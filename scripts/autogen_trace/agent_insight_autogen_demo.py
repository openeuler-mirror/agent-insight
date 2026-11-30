"""Installed demo using AutoGen's local replay model, with no model credentials."""
import asyncio
from autogen_agentchat.conditions import MaxMessageTermination
from autogen_agentchat.teams import RoundRobinGroupChat
from agent_insight_autogen import AutoGenTrace, AssistantAgent

async def run(insight):
    from autogen_ext.models.replay import ReplayChatCompletionClient
    researcher = AssistantAgent('researcher', model_client=ReplayChatCompletionClient(['Research complete']))
    reviewer = AssistantAgent('reviewer', model_client=ReplayChatCompletionClient(['Reviewed']))
    team = RoundRobinGroupChat([researcher, reviewer], termination_condition=MaxMessageTermination(3))
    result = await insight.run(team, task='Review the research')
    print(result.messages[-1].content)

async def _entry():
    async with AutoGenTrace.from_env() as insight:
        await run(insight)


def main():
    try:
        import autogen_ext.models.replay
    except ImportError:
        raise SystemExit('The demo requires autogen-ext; install this adapter with the [demo] extra') from None
    asyncio.run(_entry())


if __name__ == '__main__':
    main()
