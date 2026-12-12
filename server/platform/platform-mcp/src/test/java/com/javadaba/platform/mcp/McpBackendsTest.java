package com.javadaba.platform.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

class McpBackendsTest {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final List<String> steps = new ArrayList<>();

    private McpJsonRpcServer.Backend backend(String suffix) {
        McpOperation<String> op = new McpOperation<>("things.get", "One thing", McpOperation.READ, "x:read",
                McpSchemas.schema(Map.of(), List.of()), Map.of(), (caller, params) -> {
                    steps.add("run:" + caller);
                    if (params.has("boom")) {
                        throw new IllegalStateException("boom");
                    }
                    return "ok";
                });
        return McpBackends.of(new McpOperationRegistry<>(List.of(op)), o -> steps.add("authorize:" + o.key()),
                params -> {
                    steps.add("caller");
                    return "me";
                }, ex -> new McpToolException("translated", ex.getMessage()), suffix);
    }

    @Test
    void authorizesBeforeItResolvesTheCallerAndRuns() {
        assertEquals("ok", backend("").query("things.get", MAPPER.createObjectNode()));
        assertEquals(List.of("authorize:things.get", "caller", "run:me"), steps);
    }

    @Test
    void anUnknownOperationNamesItselfWithTheServersSuffixAndIsNeverAuthorized() {
        McpToolException ex = assertThrows(McpToolException.class, () -> backend(McpBackends.DISCOVER_HINT)
                .query("nope", MAPPER.createObjectNode()));
        assertEquals("unknown_operation", ex.code());
        assertEquals("No such operation: nope. discover lists them.", ex.getMessage());
        assertEquals(List.of(), steps);
    }

    /** card://JAVA-2602: the caller is labelled by the value a default filled in, as by one the call sent. */
    @Test
    void theCallerSeesTheParamsWithTheirDefaultsFilled() {
        McpOperation<String> op = new McpOperation<>("things.get", "One thing", McpOperation.READ, "x:read",
                McpSchemas.schema(Map.of("projectId", McpSchemas.string()), List.of()), Map.of(),
                (caller, params) -> caller);
        McpJsonRpcServer.Backend backend = McpBackends.of(new McpOperationRegistry<>(List.of(op)), o -> {
        },
                params -> "caller-in-" + params.path("projectId").asText("none"), McpBackends.UNTRANSLATED, "",
                (o, call) -> call.get(), Map.of("projectId", McpParamDefault.of(() -> MAPPER.getNodeFactory()
                        .textNode("P1"))));

        assertEquals("caller-in-P1", backend.query("things.get", MAPPER.createObjectNode()));
    }

    @Test
    void aFailureOfTheHandlerIsTranslated() {
        JsonNode params = MAPPER.createObjectNode().put("boom", true);
        McpToolException ex = assertThrows(McpToolException.class, () -> backend("").query("things.get", params));
        assertEquals("translated", ex.code());
    }
}
