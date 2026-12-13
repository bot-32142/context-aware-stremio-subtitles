"""ContextWeave 0.3.1 entry point for the Stremio Luna profile only."""

import os

from context_aware_translation.cli.main import main
from context_aware_translation.core.cancellation import raise_if_cancelled
from context_aware_translation.workflow import bootstrap


class LunaClient(bootstrap.LLMClient):
    async def chat(self, messages, step_config, cancel_check=None, **kwargs):
        # The language detector explicitly passes 0 even with a profile set to 1.
        if kwargs.get("model", step_config.model) == "gpt-6-luna":
            kwargs["temperature"] = 1.0
        return await super().chat(messages, step_config, cancel_check=cancel_check, **kwargs)


class GlossaryOnlyManager(bootstrap.TranslationContextManager):
    """Keep term extraction and translation without building or using summaries."""

    def build_context_tree(self, cancel_check=None, progress_callback=None):
        # Skip the entire write pass. Marking every term ineligible alone would
        # delete existing character/organization memory in older libraries.
        raise_if_cancelled(cancel_check)

    @staticmethod
    def _term_requires_term_memory(term):
        # Use ContextWeave's compact raw descriptions for all term types.
        return False


if __name__ == "__main__":
    bootstrap.LLMClient = LunaClient
    if os.environ.get("CONTEXTWEAVE_TERM_MEMORY", "false").lower() == "false":
        bootstrap.TranslationContextManager = GlossaryOnlyManager
    main()
