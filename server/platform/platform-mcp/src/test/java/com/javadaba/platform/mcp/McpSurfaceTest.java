package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.StreamSupport;

import static org.assertj.core.api.Assertions.assertThat;

class McpSurfaceTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final McpOperationRegistry<String> table = new McpOperationRegistry<>(List.of(
            new McpOperation<>("notes.echo", "Echoes the text", McpOperation.READ, "demo:read",
                    McpSchemas.schema(Map.of("text", McpSchemas.string()), List.of("text")), Map.of("text", "hi"),
                    (caller, params) -> Map.of("text", params.get("text").asText())),
            new McpOperation<>("notes.wipe", "Wipes the notes", McpOperation.WRITE, "demo:write",
                    McpSchemas.schema(Map.of(), List.of()), Map.of(), (caller, params) -> Map.of("wiped", true))));
    private final McpJsonRpcServer server = new McpJsonRpcServer("demo", "Demo", MAPPER);

    private McpJsonRpcServer.Backend backend(Set<String> scopes) {
        return McpBackends.of(table, op -> {
        }, params -> "ana", McpBackends.UNTRANSLATED, "",
                (op, call) -> call.get(), Map.of(), op -> scopes.contains(op.scope()));
    }

    private JsonNode call(McpSurface surface, Set<String> scopes, String method, Map<String, Object> params) {
        return server.handle(MAPPER.valueToTree(Map.of("jsonrpc", "2.0", "id", 1, "method", method,
                "params", params)), backend(scopes), surface).body();
    }

    private List<String> toolNames(McpSurface surface, Set<String> scopes) {
        List<String> names = new ArrayList<>();
        StreamSupport.stream(call(surface, scopes, "tools/list", Map.of()).at("/result/tools").spliterator(), false)
                .forEach(t -> names.add(t.get("name").asText()));
        return names;
    }

    @Test
    void dispatcherListsOnlyDiscoverAndQuery() {
        assertThat(toolNames(McpSurface.DISPATCHER, Set.of("demo:read", "demo:write")))
                .containsExactly("discover", "query");
    }

    @Test
    void toolsListsOneToolPerOperationAndNoDispatcher() {
        assertThat(toolNames(McpSurface.TOOLS, Set.of("demo:read", "demo:write")))
                .containsExactly("notes_echo", "notes_wipe");
    }

    @Test
    void coreKeepsDiscoverAndQueryBesideTheOperationsOfASmallServer() {
        assertThat(toolNames(McpSurface.CORE, Set.of("demo:read", "demo:write")))
                .containsExactly("discover", "query", "notes_echo", "notes_wipe");
    }

    @Test
    void aReadOnlyTokenSeesNoWriteToolOnAnySurface() {
        for (McpSurface surface : McpSurface.values()) {
            assertThat(toolNames(surface, Set.of("demo:read"))).as(surface.name()).doesNotContain("notes_wipe");
        }
    }

    @Test
    void aReadOnlyTokenSeesNoWriteKeyInDiscover() {
        JsonNode result = call(McpSurface.DISPATCHER, Set.of("demo:read"), "tools/call",
                Map.of("name", "discover", "arguments", Map.of())).at("/result/structuredContent/operations");

        assertThat(result).hasSize(1);
        assertThat(result.get(0).get("key").asText()).isEqualTo("notes.echo");
        assertThat(result.get(0).has("inputSchema")).as("the index carries no schema").isFalse();
    }

    @Test
    void aToolHiddenFromTheTokenAnswersUnknownTool() {
        JsonNode reply = call(McpSurface.TOOLS, Set.of("demo:read"), "tools/call",
                Map.of("name", "notes_wipe", "arguments", Map.of()));

        assertThat(reply.at("/result/isError").asBoolean() || reply.has("error")).isTrue();
        assertThat(reply.toString()).contains("unknown_tool");
    }

    @Test
    void anUnknownToolNameAnswersUnknownToolOnEverySurface() {
        for (McpSurface surface : McpSurface.values()) {
            assertThat(call(surface, Set.of("demo:read"), "tools/call",
                    Map.of("name", "nope", "arguments", Map.of())).toString()).as(surface.name())
                    .contains("unknown_tool");
        }
    }

    @Test
    void anOperationToolRunsItsOperationWithTheArgumentsAsParams() {
        JsonNode reply = call(McpSurface.TOOLS, Set.of("demo:read"), "tools/call",
                Map.of("name", "notes_echo", "arguments", Map.of("text", "hello")));

        assertThat(reply.toString()).contains("hello");
    }

    @Test
    void theSelectorParsesCaseInsensitivelyAndRejectsUnknownNames() {
        assertThat(McpSurface.parse("TOOLS")).contains(McpSurface.TOOLS);
        assertThat(McpSurface.parse("everything")).isEmpty();
        assertThat(McpSurface.parse(null)).isEmpty();
    }
}
