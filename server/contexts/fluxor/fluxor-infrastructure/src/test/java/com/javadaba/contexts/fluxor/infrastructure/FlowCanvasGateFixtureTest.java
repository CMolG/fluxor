package com.javadaba.contexts.fluxor.infrastructure;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.javadaba.contexts.fluxor.domain.FlowCompiler;
import com.javadaba.contexts.fluxor.domain.FlowDefinitionValidator;
import com.javadaba.contexts.fluxor.domain.FluxorException;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.InputStream;
import java.util.Map;
import java.util.stream.Stream;
import java.util.stream.StreamSupport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** card://JAVA-1450: raw stored gate settings must agree with the designer's shared wire fixtures. */
class FlowCanvasGateFixtureTest {
    private final ObjectMapper objectMapper = new ObjectMapper();

    static Stream<String> cases() throws Exception {
        try (InputStream in = FlowCanvasGateFixtureTest.class.getClassLoader()
                .getResourceAsStream("flow-fixtures/canvas-gate-settings.json")) {
            JsonNode fixture = new ObjectMapper().readTree(in);
            return StreamSupport.stream(fixture.get("cases").spliterator(), false)
                    .map(test -> test.get("name").asText()).toList().stream();
        }
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("cases")
    @SuppressWarnings("unchecked")
    void readsOrRejectsStoredSettings(String name) throws Exception {
        JsonNode fixture;
        try (InputStream in = getClass().getClassLoader()
                .getResourceAsStream("flow-fixtures/canvas-gate-settings.json")) {
            fixture = objectMapper.readTree(in);
        }
        JsonNode test = StreamSupport.stream(fixture.get("cases").spliterator(), false)
                .filter(row -> row.get("name").asText().equals(name)).findFirst().orElseThrow();
        ObjectNode canvas = fixture.get("canvas").deepCopy();
        ((ObjectNode) canvas.get("nodes").get(1)).setAll((ObjectNode) test.get("node"));
        Map<String, Object> wire = objectMapper.convertValue(canvas, Map.class);
        if (test.get("expected").isNull()) {
            assertThatThrownBy(() -> FlowCompiler.compile(wire, "flow-id", "Human gate"))
                    .isInstanceOfSatisfying(FluxorException.class,
                            error -> assertThat(error.code()).isEqualTo("invalid_flow_canvas"));
            return;
        }
        FlowCompiler.Compiled compiled = FlowCompiler.compile(wire, "flow-id", "Human gate");
        assertThat(compiled.problems()).isEmpty();
        FlowDefinitionValidator.validateStructure(compiled.definition());
        JsonNode definition = objectMapper.valueToTree(compiled.definition());
        assertThat(definition.get("version").asText()).isEqualTo("2");
        JsonNode gate = StreamSupport.stream(definition.get("steps").spliterator(), false)
                .filter(step -> step.get("id").asText().equals("gate")).findFirst().orElseThrow().get("gate");
        ObjectNode expected = test.get("expected").deepCopy();
        expected.put("requestChangesTo", "plan");
        expected.put("maxRounds", 3);
        assertThat(gate).isEqualTo(expected);
    }
}
