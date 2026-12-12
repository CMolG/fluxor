package com.javadaba.contexts.fluxor.domain;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;

/**
 * Compiles the designer's canvas ({@link FlowCanvas}) into a {@code fluxor-flow} v1 document, or
 * says in words why it cannot: a design that does not compile yet is still saved, so the problems
 * are an answer, not an error. Reimplemented, never copied, from fluxor-ide {@code feat/cockpit}
 * (Apache-2.0): {@code compileFlowFromCanvas} ({@code src/renderer/lib/harness-compiler.ts}) and
 * {@code exportFlow} ({@code src/main/flow-export/fluxor-flow.ts}). The rules and the round trip
 * with {@link FlowLayout} are {@code doc://contracts/fluxor-flow}.
 */
public final class FlowCompiler {

    public static final String FORMAT = "fluxor-flow";
    public static final String FORMAT_VERSION = "1";
    /** The version a document states when it has a human gate or route (ADR 0053): a reader that does not know it refuses it. */
    public static final String GATE_FORMAT_VERSION = "2";

    private FlowCompiler() {
    }

    /** {@code definition} is null exactly when {@code problems} is not empty. */
    public record Compiled(Map<String, Object> definition, List<String> problems) {
    }

    public static Compiled compile(Map<String, Object> canvasJson, String id, String name) {
        FlowCanvas canvas = FlowCanvas.parse(canvasJson);
        if (canvas.steps().isEmpty()) {
            return new Compiled(null, List.of("The flow has no steps yet."));
        }
        Map<String, FlowCanvas.Step> steps = new LinkedHashMap<>();
        canvas.steps().forEach(step -> steps.put(step.id(), step));
        Function<String, String> label = stepId -> steps.get(stepId).title().isBlank()
                ? stepId
                : "\"" + steps.get(stepId).title().trim() + "\"";

        Map<String, List<String>> dependsOn = new LinkedHashMap<>();
        Map<String, List<String>> next = new LinkedHashMap<>();
        steps.keySet().forEach(stepId -> {
            dependsOn.put(stepId, new ArrayList<>());
            next.put(stepId, new ArrayList<>());
        });
        Map<String, FlowNotes.Reading> readings = FlowNotes.read(canvas);
        List<FlowGraph.Loop> loops = new ArrayList<>();
        List<Map<String, Object>> loopEntries = new ArrayList<>();
        List<FlowGraph.Loop> returns = new ArrayList<>();
        Map<String, FlowGraph.Loop> returnByGate = new LinkedHashMap<>();
        List<String> problems = new ArrayList<>();
        for (FlowCanvas.Edge edge : canvas.edges()) {
            boolean betweenSteps = steps.containsKey(edge.source()) && steps.containsKey(edge.target());
            switch (edge.kind()) {
                case "link" -> {
                    if (betweenSteps) {
                        addUnique(dependsOn.get(edge.target()), edge.source());
                        addUnique(next.get(edge.source()), edge.target());
                    }
                }
                case "loop" -> {
                    if (betweenSteps && isGate(steps.get(edge.source()))) {
                        FlowGraph.Loop back = new FlowGraph.Loop(edge.id(), edge.source(), edge.target());
                        if (returnByGate.putIfAbsent(edge.source(), back) != null) {
                            problems.add(label.apply(edge.source()) + " has two ways back for changes: keep one.");
                        } else {
                            returns.add(back);
                        }
                    } else if (betweenSteps) {
                        loops.add(new FlowGraph.Loop(edge.id(), edge.source(), edge.target(), edge.exit()));
                        Map<String, Object> loop = new LinkedHashMap<>();
                        loop.put("id", edge.id());
                        loop.put("sourceStepId", edge.source());
                        loop.put("targetStepId", edge.target());
                        loop.put("maxIterations", FlowGraph.clampIterations(edge.maxIterations()));
                        if (edge.exit() != null) {
                            Map<String, Object> exit = new LinkedHashMap<>();
                            exit.put("evaluatorStepId", edge.exit().evaluatorStepId());
                            exit.put("verdict", edge.exit().verdict());
                            if (edge.exit().rubric() != null) {
                                exit.put("rubric", edge.exit().rubric());
                            }
                            loop.put("exit", exit);
                        }
                        loopEntries.add(loop);
                    }
                }
            }
        }

        steps.values().stream().filter(FlowCompiler::isGate).forEach(gate -> gateProblem(gate, label)
                .ifPresent(problems::add));
        List<String> circle = FlowGraph.cycle(steps.keySet(), next);
        if (!circle.isEmpty()) {
            problems.add("Steps " + String.join(" -> ", circle.stream().map(label).toList())
                    + " link in a circle: make the connection that closes it a loop.");
        } else {
            List<String> firsts = steps.keySet().stream().filter(stepId -> dependsOn.get(stepId).isEmpty()).toList();
            if (firsts.size() > 1) {
                problems.add(firsts.size() + " steps have nothing before them (" + String.join(", ",
                        firsts.stream().map(label).toList())
                        + "): link them so the flow has exactly one first step.");
            }
            problems.addAll(FlowGraph.loopProblems(loops, next, dependsOn, label));
            problems.addAll(FlowGraph.returnProblems(loops, returns, next, dependsOn, label));
        }
        problems.addAll(FlowRoutes.problems(canvas, dependsOn, next, label));
        Map<String, Object> routes = FlowRoutes.compile(canvas, FlowGraph.order(steps.keySet(), dependsOn));
        problems.addAll(FlowRoutes.repetitionProblems(routes.keySet(), loops, returns, next, dependsOn, label));
        if (!problems.isEmpty()) {
            return new Compiled(null, List.copyOf(problems));
        }

        List<Map<String, Object>> compiledSteps = new ArrayList<>();
        for (String stepId : FlowGraph.order(steps.keySet(), dependsOn)) {
            compiledSteps.add(step(steps.get(stepId), dependsOn.get(stepId), readings.get(stepId),
                    returnByGate.get(stepId), maxRounds(canvas, returnByGate.get(stepId))));
        }
        for (Map<String, Object> compiled : compiledSteps) {
            if (routes.containsKey(compiled.get("id")))
                compiled.put("route", routes.get(compiled.get("id")));
        }
        Map<String, Object> definition = new LinkedHashMap<>();
        definition.put("version", (steps.values().stream().anyMatch(FlowCompiler::isGate) || !routes.isEmpty())
                ? GATE_FORMAT_VERSION
                : FORMAT_VERSION);
        definition.put("format", FORMAT);
        definition.put("id", id);
        definition.put("name", name == null || name.isBlank()
                ? (canvas.name() == null || canvas.name().isBlank() ? "Untitled flow" : canvas.name())
                : name);
        definition.put("rootStepId", compiledSteps.get(0).get("id"));
        definition.put("steps", compiledSteps);
        if (!loopEntries.isEmpty()) {
            definition.put("loops", loopEntries);
        }
        if ("feedback".equals(canvas.contextMode())) {
            definition.put("contextMode", "feedback");
        }
        Map<String, Object> meta = new LinkedHashMap<>();
        if (canvas.meta() != null) {
            meta.putAll(canvas.meta());
            meta.remove("description");
        }
        if (!canvas.description().isBlank()) {
            meta.put("description", canvas.description());
        }
        if (!meta.isEmpty()) {
            definition.put("meta", meta);
        }
        return new Compiled(definition, List.of());
    }

    private static boolean isGate(FlowCanvas.Step step) {
        return FlowGraph.GATE_TYPE.equals(step.stepType());
    }

    private static Optional<String> gateProblem(FlowCanvas.Step gate, Function<String, String> label) {
        String name = label.apply(gate.id());
        if (gate.prompt().isBlank()) {
            return Optional.of(name + " asks a person, so it needs a question: write one.");
        }
        boolean model = gate.model() != null;
        boolean instructions = gate.systemPrompt() != null;
        boolean contract = gate.contract() != null;
        if (!gate.tools().isEmpty() || model || instructions || contract) {
            return Optional.of(name + " is answered by a person: it takes no tools, model or instructions.");
        }
        return Optional.empty();
    }

    /** The rounds a gate's way back allows: the canvas edge's passes, clamped like a loop's. */
    private static int maxRounds(FlowCanvas canvas, FlowGraph.Loop back) {
        if (back == null) {
            return 0;
        }
        return canvas.edges().stream().filter(edge -> edge.id().equals(back.id())).findFirst()
                .map(edge -> FlowGraph.clampIterations(edge.maxIterations())).orElse(FlowGraph.LOOP_DEFAULT_ITERATIONS);
    }

    private static Map<String, Object> step(FlowCanvas.Step step, List<String> dependsOn, FlowNotes.Reading reading,
            FlowGraph.Loop back, int maxRounds) {
        Map<String, Object> compiled = new LinkedHashMap<>();
        compiled.put("id", step.id());
        compiled.put("type", step.stepType().isBlank() ? "llm_call" : step.stepType());
        if (!step.title().isBlank()) {
            compiled.put("title", step.title());
        }
        if (!step.description().isBlank()) {
            compiled.put("description", step.description());
        }
        compiled.put("prompt", !step.prompt().isBlank()
                ? step.prompt()
                : !step.description().isBlank() ? step.description() : step.title());
        compiled.put("dependsOn", List.copyOf(dependsOn));
        if (step.systemPrompt() != null) {
            compiled.put("systemPrompt", step.systemPrompt());
        }
        compiled.put("tools", step.tools());
        if (isGate(step)) {
            Map<String, Object> gate = new LinkedHashMap<>();
            gate.put("approvers", step.gate() != null && step.gate().approvers() != null
                    ? step.gate().approvers()
                    : "starter");
            if (back != null) {
                gate.put("requestChangesTo", back.targetStepId());
                gate.put("maxRounds", Math.min(maxRounds, FlowGraph.GATE_MAX_ROUNDS));
            }
            if (step.gate() != null && step.gate().remindAfterDays() != null) {
                gate.put("remindAfterDays", step.gate().remindAfterDays());
            }
            compiled.put("gate", gate);
        }
        if (!reading.context().isEmpty()) {
            compiled.put("context", reading.context());
        }
        if (reading.inputs() != null) {
            compiled.put("inputs", reading.inputs());
        }
        if (step.contract() != null) {
            compiled.put("contract", step.contract());
        }
        if (step.model() != null) {
            compiled.put("model", step.model());
        }
        return compiled;
    }

    private static void addUnique(List<String> list, String value) {
        if (!list.contains(value)) {
            list.add(value);
        }
    }
}
