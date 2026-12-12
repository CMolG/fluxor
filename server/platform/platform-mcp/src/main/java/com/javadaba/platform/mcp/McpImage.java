package com.javadaba.platform.mcp;

import java.util.Base64;
import java.util.Map;

/**
 * An operation's answer that carries a picture (JAVA-3090). The server writes {@code fields} as the usual text and
 * structured content, then the picture as an MCP {@code image} content block, which a client hands the model as an
 * image rather than as base64 text.
 */
public record McpImage(Map<String, Object> fields, String mimeType, String base64) {

    public static McpImage of(Map<String, Object> fields, String mimeType, byte[] bytes) {
        return new McpImage(fields, mimeType, Base64.getEncoder().encodeToString(bytes));
    }
}
