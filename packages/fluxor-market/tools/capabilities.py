"""Cross-checks for capability manifests that the JSON schema cannot express, and the resolver that
maps the legacy loose keys (`betterOn`, `attachTools`/`blockTools`, `requires.capabilities`) to the
capabilities that now own them (card://JAVA-1849)."""

from __future__ import annotations

PROVIDER_OR_OS = {"anthropic-subscription", "anthropic-api", "bedrock", "vertex", "foundry", "api-key",
                  "macos", "windows", "linux", "wsl"}


def findings(atom, role_ids: set[str], tool_tiers: list[str]) -> list[str]:
    """Every error names the manifest file and the field."""
    m = atom.manifest
    where = atom.rel(atom.manifest_path)
    errors: list[str] = []
    for role in m.get("roles", []):
        if role not in role_ids:
            errors.append(f"{where}: roles: unknown role {role!r}")
    if m.get("toolTier") not in tool_tiers:
        errors.append(f"{where}: toolTier: {m.get('toolTier')!r} is not one of {tool_tiers}")
    for model in m.get("models", []):
        if model.count("/") != 1 or not all(model.split("/")):
            errors.append(f"{where}: models: {model!r} must be provider/model")
    for approach in m.get("approaches", []):
        if not approach.get("evidence"):
            errors.append(f"{where}: approaches[{approach.get('id')}].evidence: an execution must leave evidence")
    contradiction = sorted(set(m.get("os", [])) & set(m.get("unavailableOn", [])))
    if contradiction:
        errors.append(f"{where}: os/unavailableOn: {', '.join(contradiction)} is both listed and unavailable")
    return errors


def resolve_legacy(capabilities: list[dict], *, better_on: str | None = None, attach: list[str] | None = None,
                   block: list[str] | None = None, requires: list[str] | None = None) -> list[str]:
    """The ids of the capabilities whose `models`, `tools` or `satisfies` match a legacy key."""
    found: set[str] = set()
    for cap in capabilities:
        tools = cap.get("tools", {})
        if better_on and any(better_on in model for model in cap.get("models", [])):
            found.add(cap["id"])
        if set(attach or []) & set(tools.get("attach", [])) or set(block or []) & set(tools.get("block", [])):
            found.add(cap["id"])
        if set(requires or []) & set(cap.get("satisfies", [])):
            found.add(cap["id"])
    return sorted(found)
