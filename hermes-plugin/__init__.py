"""Hermes Python-plugin package entry point.

Defensive dual import: Hermes's plugin loader may import this package with
package context (relative import works) or load prompt_enhancer.py as a
standalone module in an environment where the package parent is unknown
(absolute import via sys.path). Both paths must work; the offline tests
also rely on the absolute form.
"""

try:
    from .prompt_enhancer import register
except ImportError:  # standalone/flat load without package context
    from prompt_enhancer import register

__all__ = ["register"]
