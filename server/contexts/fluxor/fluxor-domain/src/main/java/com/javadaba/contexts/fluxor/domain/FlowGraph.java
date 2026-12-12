package com.javadaba.contexts.fluxor.domain;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.PriorityQueue;
import java.util.Set;
import java.util.function.Function;

/**
 * The graph rules a {@code fluxor-flow} shares between its compiler ({@link FlowCompiler}) and its
 * validator ({@link FlowDefinitionValidator}), so a canvas the designer compiles and a document
 * someone imports are held to the same ones. Reimplemented from fluxor-ide {@code feat/cockpit}
 * (Apache-2.0): {@code topoSortAgenticSteps} and {@code clampLoopIterations}
 * ({@code src/types/harness.ts}) and the loop checks of {@code compileFlowFromCanvas}
 * ({@code src/renderer/lib/harness-compiler.ts}). Contract: {@code doc://contracts/fluxor-flow}.
 */
final class FlowGraph {

    static final int LOOP_DEFAULT_ITERATIONS = 3;
    static final int LOOP_MAX_ITERATIONS = 50;
    static final int VERDICT_MAX_LENGTH = 64;
    static final String GATE_TYPE = "human_gate";
    static final int GATE_MAX_ROUNDS = 50;
    static final int GATE_MAX_REMIND_DAYS = 30;

    private FlowGraph() {
    }

    /** A bounded loop-back edge: after {@code sourceStepId}, control returns to {@code targetStepId}. */
    record Loop(String id, String sourceStepId, String targetStepId, LoopExit exit) {
        Loop(String id, String sourceStepId, String targetStepId) {
            this(id, sourceStepId, targetStepId, null);
        }
    }

    /** What ends a loop early: the body step that decides, the verdict it gives, and what it grades against (nullable). */
    record LoopExit(String evaluatorStepId, String verdict, String rubric) {
    }

    /** Every step on a forward path from the loop's target to its source, both ends included. */
    static Set<String> loopBody(Loop loop, Map<String, List<String>> next, Map<String, List<String>> dependsOn) {
        Set<String> body = new LinkedHashSet<>(reachable(loop.targetStepId(), next));
        body.retainAll(reachable(loop.sourceStepId(), dependsOn));
        return body;
    }

    /** The format's step order: Kahn's algorithm, always taking the ready step with the lowest id. */
    static List<String> order(Collection<String> ids, Map<String, List<String>> dependsOn) {
        Map<String, Integer> waiting = new HashMap<>();
        Map<String, List<String>> next = new HashMap<>();
        PriorityQueue<String> ready = new PriorityQueue<>();
        for (String id : ids) {
            List<String> deps = dependsOn.getOrDefault(id, List.of());
            waiting.put(id, deps.size());
            for (String dep : deps) {
                next.computeIfAbsent(dep, k -> new ArrayList<>()).add(id);
            }
            if (deps.isEmpty()) {
                ready.add(id);
            }
        }
        List<String> ordered = new ArrayList<>();
        while (!ready.isEmpty()) {
            String id = ready.poll();
            ordered.add(id);
            for (String child : next.getOrDefault(id, List.of())) {
                if (waiting.merge(child, -1, Integer::sum) == 0) {
                    ready.add(child);
                }
            }
        }
        return ordered;
    }

    /** The first circle found by following {@code next}, as a path that ends where it starts; empty if none. */
    static List<String> cycle(Collection<String> ids, Map<String, List<String>> next) {
        Set<String> done = new LinkedHashSet<>();
        for (String start : ids) {
            List<String> found = walk(start, next, done, new LinkedHashSet<>(), new ArrayDeque<>());
            if (!found.isEmpty()) {
                return found;
            }
        }
        return List.of();
    }

    private static List<String> walk(String id, Map<String, List<String>> next, Set<String> done, Set<String> onPath,
            Deque<String> path) {
        if (onPath.contains(id)) {
            List<String> circle = new ArrayList<>();
            boolean started = false;
            for (String node : path) {
                started |= node.equals(id);
                if (started) {
                    circle.add(node);
                }
            }
            circle.add(id);
            return circle;
        }
        if (!done.add(id)) {
            return List.of();
        }
        onPath.add(id);
        path.addLast(id);
        for (String child : next.getOrDefault(id, List.of())) {
            List<String> found = walk(child, next, done, onPath, path);
            if (!found.isEmpty()) {
                return found;
            }
        }
        path.removeLast();
        onPath.remove(id);
        return List.of();
    }

    static Set<String> reachable(String from, Map<String, List<String>> adjacency) {
        Set<String> seen = new LinkedHashSet<>();
        Deque<String> stack = new ArrayDeque<>(List.of(from));
        while (!stack.isEmpty()) {
            String id = stack.pop();
            if (seen.add(id)) {
                stack.addAll(adjacency.getOrDefault(id, List.of()));
            }
        }
        return seen;
    }

    /**
     * What is wrong with a flow's loops, in words: a loop runs back to an EARLIER step (never to
     * itself), and two loops never share a step (no nesting, no overlap). A loop's body is every step
     * on a forward path from its target to its source.
     */
    static List<String> loopProblems(List<Loop> loops, Map<String, List<String>> next,
            Map<String, List<String>> dependsOn, Function<String, String> label) {
        List<String> problems = new ArrayList<>();
        Map<String, Set<String>> bodies = new LinkedHashMap<>();
        for (Loop loop : loops) {
            if (loop.sourceStepId().equals(loop.targetStepId())) {
                problems.add("A loop cannot run a step back to itself (" + label.apply(loop.sourceStepId()) + ").");
                continue;
            }
            Set<String> fromTarget = reachable(loop.targetStepId(), next);
            if (!fromTarget.contains(loop.sourceStepId())) {
                problems.add("A loop must run back to an earlier step: " + label.apply(loop.targetStepId())
                        + " does not lead to " + label.apply(loop.sourceStepId()) + ".");
                continue;
            }
            Set<String> body = loopBody(loop, next, dependsOn);
            exitProblem(loop, body, dependsOn, label).ifPresent(problems::add);
            for (Map.Entry<String, Set<String>> other : bodies.entrySet()) {
                List<String> shared = body.stream().filter(other.getValue()::contains).map(label).toList();
                if (!shared.isEmpty()) {
                    problems.add("Loops " + other.getKey() + " and " + loop.id() + " both repeat "
                            + String.join(", ", shared) + ": loops cannot be nested or overlap.");
                }
            }
            bodies.put(loop.id(), body);
        }
        return problems;
    }

    /**
     * What is wrong with a flow's gate returns, in words. A return is a {@link Loop} from a gate back
     * to the step it sends changes to: that step must come EARLIER, and the return's body (every step on
     * a path from there to the gate) must nest inside, contain or stay clear of every loop body and every
     * other return body, never share only part of them.
     */
    static List<String> returnProblems(List<Loop> loops, List<Loop> returns, Map<String, List<String>> next,
            Map<String, List<String>> dependsOn, Function<String, String> label) {
        List<String> problems = new ArrayList<>();
        List<Set<String>> otherBodies = new ArrayList<>();
        List<String> otherNames = new ArrayList<>();
        for (Loop loop : loops) {
            if (reachable(loop.targetStepId(), next).contains(loop.sourceStepId())
                    && !loop.sourceStepId().equals(loop.targetStepId())) {
                otherBodies.add(loopBody(loop, next, dependsOn));
                otherNames.add("the loop from " + label.apply(loop.sourceStepId()) + " to "
                        + label.apply(loop.targetStepId()));
            }
        }
        for (Loop back : returns) {
            String gate = label.apply(back.sourceStepId());
            if (back.sourceStepId().equals(back.targetStepId())
                    || !reachable(back.targetStepId(), next).contains(back.sourceStepId())) {
                problems.add(gate + " sends changes back to " + label.apply(back.targetStepId())
                        + ", which comes after it: pick an earlier step.");
                continue;
            }
            Set<String> body = loopBody(back, next, dependsOn);
            String name = "the way back from " + gate + " to " + label.apply(back.targetStepId());
            for (int i = 0; i < otherBodies.size(); i++) {
                Set<String> other = otherBodies.get(i);
                boolean shares = body.stream().anyMatch(other::contains);
                if (shares && !body.containsAll(other) && !other.containsAll(body)) {
                    String first = capitalize(name);
                    problems.add(first + " and " + otherNames.get(i)
                            + " share part of their steps: nest one inside the other.");
                }
            }
            otherBodies.add(body);
            otherNames.add(name);
        }
        return problems;
    }

    private static String capitalize(String text) {
        return Character.toUpperCase(text.charAt(0)) + text.substring(1);
    }

    private static Optional<String> exitProblem(Loop loop, Set<String> body, Map<String, List<String>> dependsOn,
            Function<String, String> label) {
        LoopExit exit = loop.exit();
        if (exit == null) {
            return Optional.empty();
        }
        String where = "The loop from " + label.apply(loop.sourceStepId()) + " back to "
                + label.apply(loop.targetStepId());
        if (exit.verdict() == null || exit.verdict().isBlank()) {
            return Optional.of(where + " ends on a verdict: type the verdict that ends it.");
        }
        if (exit.verdict().trim().length() > VERDICT_MAX_LENGTH) {
            return Optional.of(where + " ends on a verdict longer than " + VERDICT_MAX_LENGTH + " characters.");
        }
        if (!body.contains(exit.evaluatorStepId())) {
            String evaluator = dependsOn.containsKey(exit.evaluatorStepId())
                    ? label.apply(exit.evaluatorStepId())
                    : "'" + exit.evaluatorStepId() + "'";
            return Optional.of(where + " ends on a verdict from " + evaluator
                    + ", which it does not repeat: pick a step between them.");
        }
        return Optional.empty();
    }

    /** The IDE's clamp: whole passes, 1..50, and 3 when the value is not a number. */
    static int clampIterations(Object value) {
        int passes = value instanceof Number n && Double.isFinite(n.doubleValue())
                ? (int) Math.floor(n.doubleValue())
                : LOOP_DEFAULT_ITERATIONS;
        return Math.min(LOOP_MAX_ITERATIONS, Math.max(1, passes));
    }
}
