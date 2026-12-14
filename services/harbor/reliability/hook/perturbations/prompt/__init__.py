"""Prompt tampering (report class P): change the prompt before it reaches the model."""
from . import prompt_replace

LABEL = "prompt 篡改"
# Robustness metric this class produces (the analysis generates one metric per class).
ROBUSTNESS = "PROMPT"
MODULES = (prompt_replace,)
