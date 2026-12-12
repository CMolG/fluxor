package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.List;
import java.util.Optional;
import java.util.Set;

/**
 * What {@code tools/list} answers for each {@link McpSurface}, and which operation a tool name
 * stands for (card://JAVA-1850). It works on the operations the caller can already call, so no
 * surface lists, or resolves, what the token's scopes forbid.
 */
final class McpToolProjection {

    /** At most this many operations as tools of their own on the {@code core} surface. */
    static final int CORE_LIMIT = 18;

    /** The hot operations of a backlog session; a server with fewer operations than the limit lists all of them. */
    private static final Set<String> HOT = Set.of("cards.next", "cards.get", "cards.search", "cards.update",
            "cards.move", "cards.comment", "cards.create", "cards.reportStatus", "cards.unit", "cards.resumable",
            "cards.setCheckpoint", "cards.requestHuman", "docs.get", "docs.search", "docs.upsert");

    private McpToolProjection() {
    }

    static ArrayNode list(ObjectMapper mapper, McpSurface surface, String product, List<McpOperationView> visible) {
        ArrayNode tools = mapper.createArrayNode();
        if (surface != McpSurface.TOOLS) {
            addDispatcherTools(tools, product);
        }
        if (surface != McpSurface.DISPATCHER) {
            toolOperations(surface, visible).forEach(op -> addOperationTool(mapper, tools, op));
        }
        return tools;
    }

    /** The key a per-operation tool name stands for, among what the caller can call; empty for any other name. */
    static Optional<String> keyOf(McpSurface surface, String toolName, List<McpOperationView> visible) {
        if (surface == McpSurface.DISPATCHER) {
            return Optional.empty();
        }
        return toolOperations(surface, visible).stream()
                .filter(op -> McpToolName.fromOperationKey(op.key()).equals(toolName))
                .map(McpOperationView::key).findFirst();
    }

    private static List<McpOperationView> toolOperations(McpSurface surface, List<McpOperationView> visible) {
        if (surface == McpSurface.TOOLS || visible.size() <= CORE_LIMIT) {
            return visible;
        }
        return visible.stream().filter(op -> HOT.contains(op.key())).limit(CORE_LIMIT).toList();
    }

    private static void addDispatcherTools(ArrayNode tools, String product) {
        ObjectNode discover = tool(tools, "discover", "Lists " + product + "'s operations (key, summary, mode). "
                + "A `filter` (a key fragment, or `read` or `write`) adds each one's scope, input schema and "
                + "example. `view: \"index\"` answers every key compactly (families with suffixes only, no summaries); `intent` (free text, e.g. "
                + "\"add a note\") ranks the matching operations. Then use `query` with one of the returned keys.");
        ObjectNode discoverProperties = discover.putObject("properties");
        discoverProperties.putObject("filter").put("type", "string");
        discoverProperties.putObject("view").put("type", "string").putArray("enum").add("index");
        discoverProperties.putObject("intent").put("type", "string");
        discover.putArray("required");
        ObjectNode query = tool(tools, "query", "Runs one " + product + " operation by key with its params, "
                + "returning that operation's JSON result -- the SAME data REST returns for the same account.");
        ObjectNode properties = query.putObject("properties");
        properties.putObject("operation").put("type", "string");
        properties.putObject("params").put("type", "object");
        query.putArray("required").add("operation");
    }

    private static void addOperationTool(ObjectMapper mapper, ArrayNode tools, McpOperationView op) {
        ObjectNode node = tools.addObject();
        node.put("name", McpToolName.fromOperationKey(op.key()));
        node.put("description", op.summary());
        node.set("inputSchema", mapper.valueToTree(op.inputSchema()));
        ObjectNode annotations = node.putObject("annotations");
        annotations.put("title", op.key());
        annotations.put("readOnlyHint", McpOperation.READ.equals(op.mode()));
    }

    /** Adds a tool descriptor and returns its (still empty) input schema. */
    private static ObjectNode tool(ArrayNode tools, String name, String description) {
        ObjectNode node = tools.addObject();
        node.put("name", name);
        node.put("description", description);
        ObjectNode schema = node.putObject("inputSchema");
        schema.put("type", "object");
        return schema;
    }
}
