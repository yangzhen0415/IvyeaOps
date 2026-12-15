"""Compatibility import for integrations written before the core.users move."""
import sys
from app.core import users as _users

sys.modules[__name__] = _users
