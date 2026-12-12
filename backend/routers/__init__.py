"""FastAPI sub-routers for AppleDFU Workbench."""

from .ai_brain import configure_ai_router, router as ai_brain_router

__all__ = ["ai_brain_router", "configure_ai_router"]
