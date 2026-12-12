package com.javadaba.platform.mcp;

import java.util.Locale;
import java.util.Optional;

/**
 * Which tools a client sees on one MCP server (card://JAVA-1850). All three end in the same
 * operation registry, so validation, scopes and errors never differ between them.
 */
public enum McpSurface {
    /** {@code discover} and {@code query}: every operation behind two tools. */
    DISPATCHER,
    /** The hot operations as tools of their own, plus {@code discover} and {@code query} for the rest. */
    CORE,
    /** One tool per operation. */
    TOOLS;

    /** The selector header's value, or empty when it names no surface. */
    public static Optional<McpSurface> parse(String value) {
        if (value == null) {
            return Optional.empty();
        }
        try {
            return Optional.of(valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException ex) {
            return Optional.empty();
        }
    }
}
