package com.javadaba.contexts.fluxor.domain;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

import static com.javadaba.contexts.fluxor.domain.FlowCompilerTest.canvas;
import static com.javadaba.contexts.fluxor.domain.FlowCompilerTest.edge;
import static com.javadaba.contexts.fluxor.domain.FlowCompilerTest.loop;
import static com.javadaba.contexts.fluxor.domain.FlowCompilerTest.steps;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The human gate of {@code doc://contracts/fluxor-flow} (JAVA-1450, ADR 0053): graph rules, compiler, validator, layout. */
class FlowGateTest {

    // ── compiler ───────────────────────────────────────────────────────────────────────────

    @Test
    void aGatedCanvasCompilesToVersionTwoWithItsReturnInTheGateAndNotInLoops() {
        Map<String, Object> definition = FlowCompiler.compile(planGateBuild(3, "starter", 2), "f", "Flow").definition();

        assertThat(definition).containsEntry("version", "2").doesNotContainKey("loops");
        assertThat(steps(definition)).extracting(s -> s.get("id")).containsExactly("plan", "gate", "build");
        assertThat(steps(definition).get(1)).containsEntry("type", "human_gate").containsEntry("tools", List.of())
                .containsEntry("prompt", "Ready?").containsEntry("gate", Map.of("approvers", "starter",
                        "requestChangesTo", "plan", "maxRounds", 3, "remindAfterDays", 2))
                .doesNotContainKeys("model", "systemPrompt", "contract");
    }

    @Test
    void aGateWithNoReturnOrSettingsWritesJustTheStarter() {
        Map<String, Object> gate = gateNode("gate", "Ready?");
        gate.remove("gate");
        Map<String, Object> definition = FlowCompiler.compile(canvas(
                List.of(FlowCompilerTest.step("plan", "Plan", "", "Plan"), gate),
                List.of(edge("e", "plan", "gate", "link"))), "f", "Flow").definition();

        assertThat(steps(definition).get(1)).containsEntry("gate", Map.of("approvers", "starter"));
        assertThat(definition).containsEntry("version", "2");
    }

    @Test
    void aGateFreeCanvasStaysAtVersionOne() {
        Map<String, Object> definition = FlowCompiler.compile(canvas(
                List.of(FlowCompilerTest.step("a", "A", "", "a"), FlowCompilerTest.step("b", "B", "", "b")),
                List.of(edge("e", "a", "b", "link"), loop("l", "b", "a", 2))), "f", "Flow").definition();

        assertThat(definition).containsEntry("version", "1");
        assertThat(definition.get("loops")).isNotNull();
    }

    @Test
    void aGateNeedsAQuestionAndTakesNoModelToolsOrInstructions() {
        assertProblem(withGate(gateNode("gate", "  ")),
                "\"Approve\" asks a person, so it needs a question: write one.");
        for (Map.Entry<String, Object> extra : Map.<String, Object>of("tools", List.of("web"), "model", "m",
                "systemPrompt", "be kind", "contract", Map.of("k", "v")).entrySet()) {
            Map<String, Object> gate = gateNode("gate", "Ready?");
            gate.put(extra.getKey(), extra.getValue());
            assertProblem(withGate(gate),
                    "\"Approve\" is answered by a person: it takes no tools, model or instructions.");
        }
    }

    @Test
    void twoReturnsOrAReturnToALaterStepAreProblemsAndNoDefinition() {
        List<Map<String, Object>> nodes = nodes();
        List<Map<String, Object>> edges = new ArrayList<>(links());
        edges.add(loop("r1", "gate", "plan", 3));
        edges.add(loop("r2", "gate", "plan", 2));
        assertProblem(canvas(nodes, edges), "\"Approve\" has two ways back for changes: keep one.");

        List<Map<String, Object>> later = new ArrayList<>(links());
        later.add(loop("r", "gate", "build", 3));
        assertProblem(canvas(nodes, later),
                "\"Approve\" sends changes back to \"Build\", which comes after it: pick an earlier step.");
    }

    // card://JAVA-1450: empty forbidden fields must not produce an export the validator rejects.
    @ParameterizedTest
    @MethodSource("emptyForbiddenFields")
    void aGateRejectsForbiddenFieldsEvenWhenEmpty(String field, Object value) {
        Map<String, Object> gate = gateNode("gate", "Ready?");
        gate.put(field, value);
        assertProblem(withGate(gate),
                "\"Approve\" is answered by a person: it takes no tools, model or instructions.");
    }

    private static Stream<Arguments> emptyForbiddenFields() {
        return Stream.of(Arguments.of("model", ""), Arguments.of("model", "  "),
                Arguments.of("systemPrompt", ""), Arguments.of("systemPrompt", " \t "),
                Arguments.of("contract", Map.of()));
    }

    @Test
    void aReturnThatPartlyOverlapsALoopIsAProblemButADisjointOneIsNot() {
        List<Map<String, Object>> nodes = List.of(FlowCompilerTest.step("a", "A", "", "a"),
                FlowCompilerTest.step("b", "B", "", "b"), gateNode("gate", "Ok?"),
                FlowCompilerTest.step("c", "C", "", "c"), FlowCompilerTest.step("d", "D", "", "d"));
        List<Map<String, Object>> chain = List.of(edge("1", "a", "b", "link"), edge("2", "b", "gate", "link"),
                edge("3", "gate", "c", "link"), edge("4", "c", "d", "link"));

        List<Map<String, Object>> overlap = new ArrayList<>(chain);
        overlap.add(loop("back", "gate", "b", 3)); // body {b, gate}
        overlap.add(loop("again", "c", "gate", 2)); // body {gate, c}: shares gate, neither contains the other
        assertThat(FlowCompiler.compile(canvas(nodes, overlap), "f", "F").problems()).anyMatch(
                p -> p.contains("The way back from \"Approve\" to \"B\"") && p.contains("share part of their steps"));

        List<Map<String, Object>> disjoint = new ArrayList<>(chain);
        disjoint.add(loop("back", "gate", "a", 3));
        disjoint.add(loop("disjoint", "d", "c", 2));
        assertThat(FlowCompiler.compile(canvas(nodes, disjoint), "f", "F").problems()).isEmpty();
    }

    @Test
    void aLoopBodyMayNestInsideAGateReturnBody() {
        List<Map<String, Object>> edges = new ArrayList<>(List.of(
                edge("1", "a", "b", "link"), edge("2", "b", "gate", "link")));
        edges.add(loop("return", "gate", "a", 3));
        edges.add(loop("inner", "b", "a", 2));
        Map<String, Object> input = canvas(List.of(FlowCompilerTest.step("a", "A", "", "a"),
                FlowCompilerTest.step("b", "B", "", "b"), gateNode("gate", "Ready?")), edges);
        FlowCompiler.Compiled compiled = FlowCompiler.compile(input, "f", "F");

        assertThat(compiled.problems()).isEmpty();
        FlowDefinitionValidator.validateStructure(compiled.definition());
    }

    @Test
    void aGateReturnBodyMayNestInsideALoopBody() {
        List<Map<String, Object>> edges = new ArrayList<>(links());
        edges.add(loop("return", "gate", "plan", 3));
        edges.add(loop("outer", "build", "plan", 2));
        FlowCompiler.Compiled compiled = FlowCompiler.compile(canvas(nodes(), edges), "f", "F");

        assertThat(compiled.problems()).isEmpty();
        FlowDefinitionValidator.validateStructure(compiled.definition());
    }

    @Test
    void aGateInsideALoopWithNoReturnOfItsOwnIsValid() {
        List<Map<String, Object>> edges = new ArrayList<>(links());
        edges.add(loop("l", "build", "plan", 2));
        FlowCompiler.Compiled compiled = FlowCompiler.compile(canvas(nodes(), edges), "f", "F");

        assertThat(compiled.problems()).isEmpty();
        assertThat(compiled.definition()).containsEntry("version", "2");
    }

    @Test
    void aMalformedGateOrAnExitOnAReturnIsAnInvalidCanvas() {
        Map<String, Object> badApprover = gateNode("gate", "Ok?");
        badApprover.put("gate", Map.of("approvers", "everyone"));
        assertThatThrownBy(() -> FlowCompiler.compile(withGate(badApprover), "f", "F"))
                .isInstanceOf(FluxorException.class).hasMessageContaining("'gate'");

        Map<String, Object> onPlainStep = FlowCompilerTest.step("a", "A", "", "a");
        onPlainStep.put("gate", Map.of());
        assertThatThrownBy(() -> FlowCompiler.compile(canvas(List.of(onPlainStep), List.of()), "f", "F"))
                .isInstanceOf(FluxorException.class).hasMessageContaining("only a human gate");

        Map<String, Object> remind = gateNode("gate", "Ok?");
        remind.put("gate", Map.of("remindAfterDays", 99));
        assertThatThrownBy(() -> FlowCompiler.compile(withGate(remind), "f", "F"))
                .isInstanceOf(FluxorException.class).hasMessageContaining("remindAfterDays");

        Map<String, Object> verdict = loop("r", "gate", "plan", 3);
        verdict.put("exit", Map.of("evaluatorStepId", "plan", "verdict", "ok"));
        List<Map<String, Object>> edges = new ArrayList<>(links());
        edges.add(verdict);
        assertThatThrownBy(() -> FlowCompiler.compile(canvas(nodes(), edges), "f", "F"))
                .isInstanceOf(FluxorException.class).hasMessageContaining("verdict");
    }

    // ── validator ──────────────────────────────────────────────────────────────────────────

    @Test
    void aGatedVersionTwoDocumentIsValidAndGatesInsideLoopsToo() {
        FlowDefinitionValidator.validateStructure(gated("2", gate("plan", 3)));
        FlowDefinitionValidator.validateStructure(gated("2", Map.of("approvers", "project")));
    }

    @Test
    void aGateUnderVersionOneOrNoVersionOrThreeIsRefused() {
        assertRejected(gated("1", gate("plan", 3)),
                "Step 'gate' is a human gate, which needs \"version\": \"2\".");
        assertRejected(gated(null, gate("plan", 3)),
                "Step 'gate' is a human gate, which needs \"version\": \"2\".");
        assertRejected(gated("3", gate("plan", 3)), "'version' must be \"1\" or \"2\"");
    }

    @Test
    void eachGateFieldErrorNamesTheField() {
        assertRejected(gated("2", Map.of("approvers", "nobody")), "gate.approvers");
        assertRejected(gated("2", Map.of("approvers", "starter", "extra", 1)), "unknown field 'extra'");
        assertRejected(gated("2", Map.of("approvers", "starter", "remindAfterDays", 31)), "remindAfterDays");
        assertRejected(gated("2", Map.of("approvers", "starter", "maxRounds", 3)), "maxRounds needs requestChangesTo");
        assertRejected(gated("2", gate("plan", 0)), "maxRounds must be a whole number from 1 to 50");
        assertRejected(gated("2", gate("plan", 51)), "maxRounds must be a whole number from 1 to 50");
        assertRejected(gated("2", Map.of("approvers", "starter", "requestChangesTo", "plan")), "maxRounds");
        assertRejected(gated("2", gate("ghost", 3)), "requestChangesTo must be the id");
        assertRejected(gated("2", gate("gate", 3)), "does not come before it");
        assertRejected(gated("2", gate("build", 3)), "does not come before it");
        Map<String, Object> notAnObject = gated("2", Map.of());
        step(notAnObject, "gate").put("gate", "yes");
        assertRejected(notAnObject, "gate is required on a human gate and must be an object");
    }

    @Test
    void aGateWithABlankQuestionOrAToolOrAModelIsRefusedAndOnlyAGateCarriesGate() {
        Map<String, Object> blank = gated("2", gate("plan", 3));
        step(blank, "gate").put("prompt", " ");
        assertRejected(blank, "Step 'gate' is a human gate: its 'prompt'");
        for (String field : List.of("model", "systemPrompt")) {
            Map<String, Object> document = gated("2", gate("plan", 3));
            step(document, "gate").put(field, "x");
            assertRejected(document, "takes no tools, model, systemPrompt or contract");
        }
        Map<String, Object> tools = gated("2", gate("plan", 3));
        step(tools, "gate").put("tools", List.of("web"));
        assertRejected(tools, "takes no tools");
        Map<String, Object> plain = gated("2", gate("plan", 3));
        step(plain, "build").put("gate", Map.of("approvers", "starter"));
        assertRejected(plain, "has a 'gate' but is not a human gate");
    }

    @Test
    void aLoopFromAGateOrOverlappingTheReturnIsRefused() {
        Map<String, Object> fromGate = gated("2", Map.of("approvers", "starter"));
        fromGate.put("loops", List.of(Map.of("id", "l", "sourceStepId", "gate", "targetStepId", "plan",
                "maxIterations", 3)));
        assertRejected(fromGate, "starts at the human gate");

        Map<String, Object> overlapping = gated("2", gate("plan", 3));
        List<Map<String, Object>> chain = new ArrayList<>(List.of(plain("plan", List.of()),
                gateStep("gate", List.of("plan"), gate("plan", 3)), plain("mid", List.of("gate")),
                plain("end", List.of("mid"))));
        // return body {plan, gate}; loop end->gate body {gate, mid, end}: partial overlap on gate
        overlapping.put("steps", chain);
        overlapping.put("loops", List.of(Map.of("id", "l", "sourceStepId", "end", "targetStepId", "gate",
                "maxIterations", 2)));
        assertRejected(overlapping, "share part of their steps");
    }

    @Test
    void aVersionOneDocumentValidatesUnchanged() {
        Map<String, Object> document = new HashMap<>();
        document.put("version", "1");
        document.put("steps", List.of(plain("plan", List.of()), plain("build", List.of("plan"))));
        FlowDefinitionValidator.validateStructure(document);
    }

    // ── layout ─────────────────────────────────────────────────────────────────────────────

    @SuppressWarnings("unchecked")
    @Test
    void aGatedDefinitionLaysOutTheGateNodeAndItsReturnEdgeCarryingTheRounds() {
        Map<String, Object> canvas = FlowLayout.layout(gated("2", gate("plan", 4)), "F");

        List<Map<String, Object>> nodes = (List<Map<String, Object>>) canvas.get("nodes");
        Map<String, Object> gate = nodes.stream().filter(n -> "gate".equals(n.get("id"))).findFirst().orElseThrow();
        assertThat(gate).containsEntry("stepType", "human_gate").containsEntry("gate",
                Map.of("approvers", "starter"));
        Map<String, Object> back = ((List<Map<String, Object>>) canvas.get("edges")).stream()
                .filter(e -> "gate-return:gate".equals(e.get("id"))).findFirst().orElseThrow();
        assertThat(back).containsEntry("kind", "loop").containsEntry("source", "gate")
                .containsEntry("target", "plan").containsEntry("maxIterations", 4)
                .containsEntry("sourceHandle", "bottom").containsEntry("targetHandle", "bottom");
    }

    @Test
    void theLaidOutCanvasCompilesBackToTheSameDefinition() {
        Map<String, Object> definition = gated("2", gate("plan", 4));
        definition.put("id", "f");
        definition.put("name", "Flow");
        Map<String, Object> canvas = FlowLayout.layout(definition, "F");

        Map<String, Object> again = FlowCompiler.compile(canvas, "f", "Flow").definition();
        assertThat(again).containsEntry("version", "2");
        assertThat(steps(again).get(1)).containsEntry("gate", Map.of("approvers", "starter",
                "requestChangesTo", "plan", "maxRounds", 4));
    }

    // ── builders ───────────────────────────────────────────────────────────────────────────

    private static Map<String, Object> gate(String back, int rounds) {
        return Map.of("approvers", "starter", "requestChangesTo", back, "maxRounds", rounds);
    }

    private static Map<String, Object> plain(String id, List<String> dependsOn) {
        return new LinkedHashMap<>(Map.of("id", id, "type", "llm_call", "prompt", "do it", "dependsOn", dependsOn,
                "tools", List.of()));
    }

    private static Map<String, Object> gateStep(String id, List<String> dependsOn, Map<String, Object> gate) {
        return new LinkedHashMap<>(Map.of("id", id, "type", "human_gate", "prompt", "Ready?", "dependsOn", dependsOn,
                "tools", List.of(), "gate", gate));
    }

    private static Map<String, Object> gated(String version, Map<String, Object> gate) {
        Map<String, Object> document = new HashMap<>();
        if (version != null) {
            document.put("version", version);
        }
        document.put("steps", new ArrayList<>(List.of(plain("plan", List.of()),
                gateStep("gate", List.of("plan"), gate), plain("build", List.of("gate")))));
        return document;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> step(Map<String, Object> document, String id) {
        return ((List<Map<String, Object>>) document.get("steps")).stream().filter(s -> id.equals(s.get("id")))
                .findFirst().orElseThrow();
    }

    private static Map<String, Object> gateNode(String id, String prompt) {
        Map<String, Object> node = FlowCompilerTest.step(id, "Approve", "", prompt);
        node.put("stepType", "human_gate");
        node.put("gate", Map.of("approvers", "starter"));
        return node;
    }

    private static List<Map<String, Object>> nodes() {
        return List.of(FlowCompilerTest.step("plan", "Plan", "", "Plan it"), gateNode("gate", "Ready?"),
                FlowCompilerTest.step("build", "Build", "", "Build it"));
    }

    private static List<Map<String, Object>> links() {
        return List.of(edge("1", "plan", "gate", "link"), edge("2", "gate", "build", "link"));
    }

    private static Map<String, Object> withGate(Map<String, Object> gate) {
        return canvas(List.of(FlowCompilerTest.step("plan", "Plan", "", "Plan it"), gate,
                FlowCompilerTest.step("build", "Build", "", "Build it")), links());
    }

    private static Map<String, Object> planGateBuild(int rounds, String approvers, int remind) {
        Map<String, Object> gate = gateNode("gate", "Ready?");
        gate.put("gate", Map.of("approvers", approvers, "remindAfterDays", remind));
        List<Map<String, Object>> edges = new ArrayList<>(links());
        edges.add(loop("back", "gate", "plan", rounds));
        return canvas(List.of(FlowCompilerTest.step("plan", "Plan", "", "Plan it"), gate,
                FlowCompilerTest.step("build", "Build", "", "Build it")), edges);
    }

    private static void assertProblem(Map<String, Object> canvas, String problem) {
        FlowCompiler.Compiled compiled = FlowCompiler.compile(canvas, "f", "F");
        assertThat(compiled.definition()).isNull();
        assertThat(compiled.problems()).contains(problem);
    }

    private static void assertRejected(Map<String, Object> definition, String message) {
        assertThatThrownBy(() -> FlowDefinitionValidator.validateStructure(definition))
                .isInstanceOf(FluxorException.class).hasMessageContaining(message);
    }
}
