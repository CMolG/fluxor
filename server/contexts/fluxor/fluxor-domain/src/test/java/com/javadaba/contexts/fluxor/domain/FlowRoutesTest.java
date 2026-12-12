package com.javadaba.contexts.fluxor.domain;

import org.junit.jupiter.api.Test;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import static com.javadaba.contexts.fluxor.domain.FlowCompilerTest.*;
import static org.assertj.core.api.Assertions.*;

class FlowRoutesTest {
    @Test
    void routingCompilesAtVersionTwoInStepOrderAndLaysOutUnchanged() {
        var compiled = FlowCompiler.compile(routed(), "f", "Flow");
        assertThat(compiled.problems()).isEmpty();
        var definition = compiled.definition();
        assertThat(definition).containsEntry("version", "2");
        assertThat(steps(definition).get(0)).containsEntry("route", Map.of("branches", List.of(
                Map.of("key", "other", "stepId", "answer"), Map.of("key", "bug", "stepId", "fix")),
                "default", "other"));
        FlowDefinitionValidator.validateStructure(definition);
        assertThat(FlowCompiler.compile(FlowLayout.layout(definition, "Flow"), "f", "Flow").definition())
                .isEqualTo(definition);
    }

    @Test
    void aKeylessRouterKeepsItsVersionOneBytes() {
        var canvas = routed();
        edges(canvas).forEach(e -> e.remove("branch"));
        var compiled = FlowCompiler.compile(canvas, "f", "Flow").definition();
        assertThat(compiled).containsEntry("version", "1");
        assertThat(steps(compiled).get(0)).doesNotContainKey("route");
        assertThat(FlowCompiler.compile(FlowLayout.layout(compiled, "Flow"), "f", "Flow").definition().toString())
                .isEqualTo(compiled.toString());
    }

    @Test
    void compileProblemsAreActionableAndNeverProduceADefinition() {
        var c = routed();
        edges(c).get(1).remove("branch");
        problem(c, "\"Classify\" picks one branch, so each connection out of it needs a key: add one to \"Fix it\".");
        c = routed();
        edges(c).get(1).put("branch", Map.of("key", "OTHER"));
        problem(c,
                "\"Classify\" has two branches keyed \"OTHER\" (\"Answer it\" and \"Fix it\"): give each its own key.");
        c = routed();
        edges(c).get(0).put("branch", Map.of("key", "other"));
        problem(c, "\"Classify\" has no default branch: mark the one to take when no key matches.");
        c = routed();
        edges(c).get(1).put("branch", Map.of("key", "bug", "default", true));
        problem(c, "\"Classify\" has two default branches (\"Answer it\", \"Fix it\"): keep one.");
        c = routed();
        edges(c).get(1).put("branch", Map.of("key", "x".repeat(65)));
        problem(c, "The key on \"Classify\"'s branch to \"Fix it\" is longer than 64 characters.");
        c = routed();
        nodes(c).get(0).put("stepType", "llm_call");
        problem(c,
                "\"Classify\" is not a router, so its connection to \"Answer it\" cannot carry a key: make it a router or remove the key.");
        c = routed();
        edges(c).add(edge("extra", "answer", "fix", "link"));
        problem(c,
                "\"Fix it\" is a branch of \"Classify\" and also follows \"Answer it\": a branch has only its router before it.");
        c = routed();
        edges(c).add(loop("back", "reply", "classify", 3));
        problem(c,
                "The loop from \"Reply\" back to \"Classify\" repeats the branches of \"Classify\": put the router before or after the loop.");
    }

    @Test
    void routeInsideAGateReturnIsRefusedButARouterAtTheEndOfALoopIsAllowed() {
        var c = routed();
        var gate = nodes(c).get(3);
        gate.put("stepType", "human_gate");
        gate.put("prompt", "Ready?");
        edges(c).add(loop("back", "reply", "classify", 3));
        problem(c,
                "The way back from \"Reply\" back to \"Classify\" repeats the branches of \"Classify\": put the router before or after the way back.");
        c = routed();
        var start = FlowCompilerTest.step("start", "Start", "", "Start");
        nodes(c).add(start);
        edges(c).add(edge("first", "start", "classify", "link"));
        edges(c).add(loop("back", "classify", "start", 3));
        var compiled = FlowCompiler.compile(c, "f", "F");
        assertThat(compiled.problems()).isEmpty();
        FlowDefinitionValidator.validateStructure(compiled.definition());
    }

    @Test
    void malformedCanvasBranchesAreRefused() {
        for (Object branch : List.of("bug", Map.of("key", 2), Map.of("key", "bug", "default", false),
                Map.of("key", "bug", "unknown", true))) {
            var c = routed();
            edges(c).get(0).put("branch", branch);
            assertThatThrownBy(() -> FlowCanvas.parse(c)).isInstanceOf(FluxorException.class)
                    .hasMessageContaining("branch");
        }
        for (String kind : List.of("loop", "attachment")) {
            var c = routed();
            edges(c).get(0).put("kind", kind);
            assertThatThrownBy(() -> FlowCanvas.parse(c)).isInstanceOf(FluxorException.class)
                    .hasMessageContaining("branch");
        }
    }

    @Test
    void routesRequireVersionTwoIncludingWhenVersionIsAbsent() {
        for (String version : List.of("1", "absent")) {
            var d = document();
            if (version.equals("absent"))
                d.remove("version");
            else
                d.put("version", version);
            reject(d, "Step 'classify' routes to one branch, which needs \"version\": \"2\".");
        }
    }

    @Test
    void invalidRouteFieldsAndSuccessorsAreRefused() {
        for (Object route : List.of("bug", Map.of("branches", List.of(), "default", "other"),
                Map.of("branches", List.of(Map.of("key", "bug", "stepId", "fix", "extra", 1)), "default", "bug"),
                Map.of("branches", List.of(Map.of("key", " bug ", "stepId", "fix")), "default", "bug"),
                Map.of("branches", List.of(Map.of("key", "x".repeat(65), "stepId", "fix")), "default", "bug"),
                Map.of("branches", List.of(Map.of("key", "bug", "stepId", "ghost")), "default", "bug"),
                Map.of("branches", List.of(Map.of("key", "bug", "stepId", "fix")), "default", "missing"),
                Map.of("branches", List.of(Map.of("key", "bug", "stepId", "fix")), "default", "bug", "extra", 1))) {
            var d = document();
            steps(d).get(0).put("route", route);
            reject(d, "classify");
        }
        var d = document();
        steps(d).get(0).put("type", "llm_call");
        reject(d, "router");
        d = document();
        steps(d).get(2).put("dependsOn", List.of("classify", "answer"));
        reject(d, "fix");
        d = document();
        steps(d).get(2).put("dependsOn", List.of("answer"));
        reject(d, "fix");
        d = document();
        steps(d).get(0).put("route",
                Map.of("branches", List.of(Map.of("key", "bug", "stepId", "fix")), "default", "bug"));
        reject(d, "answer");
        d = document();
        d.put("loops",
                List.of(Map.of("id", "back", "sourceStepId", "reply", "targetStepId", "classify", "maxIterations", 3)));
        reject(d, "repeats the branches");
    }

    @Test
    void branchOrderUsesStepsNotConnectionOrderAndKeysTrimAtTheBoundary() {
        var c = routed();
        java.util.Collections.swap(edges(c), 0, 1);
        edges(c).get(1).put("branch", Map.of("key", " other ", "default", true));
        var compiled = FlowCompiler.compile(c, "f", "Flow");
        assertThat(compiled.problems()).isEmpty();
        assertThat(steps(compiled.definition()).get(0)).containsEntry("route", Map.of("branches", List.of(
                Map.of("key", "other", "stepId", "answer"), Map.of("key", "bug", "stepId", "fix")), "default",
                "other"));
    }

    @Test
    void definitionRefusesDuplicateKeysTargetsAndMalformedKeyTypes() {
        for (Object branch : List.of(Map.of("key", "OTHER", "stepId", "fix"),
                Map.of("key", "different", "stepId", "answer"), Map.of("key", 1, "stepId", "fix"),
                Map.of("key", "", "stepId", "fix"), Map.of("key", "bug"))) {
            var d = document();
            steps(d).get(0).put("route", Map.of("branches", List.of(Map.of("key", "other", "stepId", "answer"), branch),
                    "default", "other"));
            reject(d, "classify");
        }
        var d = document();
        steps(d).get(0).put("route", null);
        reject(d, "classify");
        var c = routed();
        edges(c).get(0).put("branch", null);
        assertThatThrownBy(() -> FlowCanvas.parse(c)).isInstanceOf(FluxorException.class)
                .hasMessageContaining("branch");
    }

    @Test
    void parallelLinksCannotCompileTwoBranchesToTheSameStep() {
        var c = routed();
        var extra = edge("extra", "classify", "answer", "link");
        extra.put("branch", Map.of("key", "another"));
        edges(c).add(extra);
        problem(c, "\"Classify\" has two connections to \"Answer it\": keep one branch connection.");
    }

    static Map<String, Object> routed() {
        var router = FlowCompilerTest.step("classify", "Classify", "", "Label it");
        router.put("stepType", "router");
        var a = edge("a", "classify", "answer", "link");
        a.put("branch", Map.of("key", "other", "default", true));
        var b = edge("b", "classify", "fix", "link");
        b.put("branch", Map.of("key", "bug"));
        return canvas(new ArrayList<>(List.of(router, FlowCompilerTest.step("answer", "Answer it", "", "Answer"),
                FlowCompilerTest.step("fix", "Fix it", "", "Fix"),
                FlowCompilerTest.step("reply", "Reply", "", "Reply"))),
                new ArrayList<>(
                        List.of(a, b, edge("c", "answer", "reply", "link"), edge("d", "fix", "reply", "link"))));
    }
    static Map<String, Object> document() {
        var d = new LinkedHashMap<>(FlowCompiler.compile(routed(), "f", "Flow").definition());
        return d;
    }
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> edges(Map<String, Object> c) {
        return (List<Map<String, Object>>) c.get("edges");
    }
    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> nodes(Map<String, Object> c) {
        return (List<Map<String, Object>>) c.get("nodes");
    }
    private static void problem(Map<String, Object> c, String text) {
        var result = FlowCompiler.compile(c, "f", "F");
        assertThat(result.definition()).isNull();
        assertThat(result.problems()).contains(text);
    }
    private static void reject(Map<String, Object> d, String text) {
        assertThatThrownBy(() -> FlowDefinitionValidator.validateStructure(d)).isInstanceOf(FluxorException.class)
                .hasMessageContaining(text);
    }
}
