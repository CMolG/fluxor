package com.javadaba.platform.mcp;

import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

public final class McpToolName {

    /** What MCP clients accept of a tool name, and the longest one the strictest of them takes. */
    private static final Pattern VALID = Pattern.compile("[a-zA-Z0-9_-]{1,63}");

    private McpToolName() {
    }

    public static String fromProductSlug(String slug) {
        return slug.replace('-', '_');
    }

    /** {@code cards.move} becomes {@code cards_move}: the only change, so it reverses through the table. */
    public static String fromOperationKey(String key) {
        return key.replace('.', '_');
    }

    /**
     * Startup check for a table: every key names a legal tool and no two keys name the same one.
     * Throws {@link IllegalArgumentException}, so a table that cannot be a tool surface never boots.
     */
    public static void requireProjectable(Iterable<String> keys) {
        Map<String, String> seen = new HashMap<>();
        for (String key : keys) {
            String name = fromOperationKey(key);
            if (!VALID.matcher(name).matches()) {
                throw new IllegalArgumentException("MCP operation key is not a legal tool name: " + key);
            }
            String other = seen.put(name, key);
            if (other != null) {
                throw new IllegalArgumentException("MCP operation keys " + other + " and " + key
                        + " share the tool name " + name);
            }
        }
    }
}
