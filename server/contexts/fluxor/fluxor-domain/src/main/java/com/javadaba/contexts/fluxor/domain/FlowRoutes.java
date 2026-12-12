package com.javadaba.contexts.fluxor.domain;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;

/** Routing rules shared by the designer's compiler and the interchange validator (ADR 0054). */
final class FlowRoutes {
    private FlowRoutes() {
    }

    static Map<String, Object> compile(FlowCanvas canvas, List<String> order) {
        Map<String, Object> routes = new LinkedHashMap<>();
        for (FlowCanvas.Step step : canvas.steps()) {
            List<FlowCanvas.Edge> edges = canvas.edges().stream()
                    .filter(e -> e.kind().equals("link") && e.source().equals(step.id())).toList();
            if (edges.stream().noneMatch(e -> e.branch() != null))
                continue;
            List<Map<String, Object>> branches = new ArrayList<>();
            String fallback = "";
            for (String id : order) {
                for (FlowCanvas.Edge edge : edges) {
                    if (!edge.target().equals(id) || edge.branch() == null)
                        continue;
                    Map<String, Object> branch = new LinkedHashMap<>();
                    branch.put("key", edge.branch().key());
                    branch.put("stepId", id);
                    branches.add(branch);
                    if (edge.branch().isDefault())
                        fallback = edge.branch().key();
                }
            }
            Map<String, Object> route = new LinkedHashMap<>();
            route.put("branches", branches);
            route.put("default", fallback);
            routes.put(step.id(), route);
        }
        return routes;
    }

    static List<String> problems(FlowCanvas canvas, Map<String, List<String>> dependsOn,
            Map<String, List<String>> next, Function<String, String> label) {
        List<String> problems = new ArrayList<>();
        for (FlowCanvas.Step step : canvas.steps()) {
            List<FlowCanvas.Edge> edges = canvas.edges().stream().filter(e -> e.kind().equals("link")
                    && e.source().equals(step.id()) && dependsOn.containsKey(e.target())).toList();
            if (edges.stream().noneMatch(e -> e.branch() != null))
                continue;
            if (!"router".equals(step.stepType())) {
                edges.stream().filter(e -> e.branch() != null).forEach(e -> problems.add(label.apply(step.id())
                        + " is not a router, so its connection to " + label.apply(e.target())
                        + " cannot carry a key: make it a router or remove the key."));
                continue;
            }
            String router = label.apply(step.id());
            Map<String, String> keys = new LinkedHashMap<>();
            List<String> defaults = new ArrayList<>();
            Set<String> targets = new LinkedHashSet<>();
            for (FlowCanvas.Edge edge : edges) {
                if (!targets.add(edge.target())) {
                    problems.add(router + " has two connections to " + label.apply(edge.target())
                            + ": keep one branch connection.");
                }
                FlowCanvas.Branch branch = edge.branch();
                String target = label.apply(edge.target());
                if (branch == null || branch.key().isBlank()) {
                    problems.add(router + " picks one branch, so each connection out of it needs a key: add one to "
                            + target + ".");
                    continue;
                }
                if (branch.key().length() > 64)
                    problems.add("The key on " + router + "'s branch to " + target + " is longer than 64 characters.");
                String other = keys.putIfAbsent(branch.key().toLowerCase(Locale.ROOT), edge.target());
                if (other != null)
                    problems.add(router + " has two branches keyed \"" + branch.key() + "\" ("
                            + label.apply(other) + " and " + target + "): give each its own key.");
                if (branch.isDefault())
                    defaults.add(target);
                for (String dep : dependsOn.get(edge.target())) {
                    if (!dep.equals(step.id()))
                        problems.add(target + " is a branch of " + router + " and also follows "
                                + label.apply(dep) + ": a branch has only its router before it.");
                }
            }
            if (defaults.isEmpty())
                problems.add(router + " has no default branch: mark the one to take when no key matches.");
            if (defaults.size() > 1)
                problems.add(router + " has two default branches (" + String.join(", ", defaults) + "): keep one.");
        }
        // A keyed connection to a note is not a branch, and must never disappear silently.
        for (FlowCanvas.Edge edge : canvas.edges()) {
            if (edge.branch() != null
                    && (!dependsOn.containsKey(edge.source()) || !dependsOn.containsKey(edge.target())))
                problems.add("A branch must connect a router to a step: connection '" + edge.id() + "' does not.");
        }
        return problems;
    }

    @SuppressWarnings("unchecked")
    static void validate(Map<String, Object> definition, List<Object> steps, Map<String, List<String>> deps) {
        Map<String, Object> routes = new LinkedHashMap<>();
        for (Object raw : steps) {
            Map<String, Object> step = (Map<String, Object>) raw;
            if (!step.containsKey("route"))
                continue;
            String id = (String) step.get("id");
            String where = "Step '" + id + "' route";
            if (!"router".equals(step.get("type")))
                throw invalid(where + " is only allowed on a router.");
            if (!FlowCompiler.GATE_FORMAT_VERSION.equals(definition.get("version")))
                throw invalid("Step '" + id + "' routes to one branch, which needs \"version\": \"2\".");
            if (!(step.get("route") instanceof Map<?, ?> route)
                    || !route.keySet().equals(Set.of("branches", "default")))
                throw invalid(where + " must be an object with exactly branches and default.");
            if (!(route.get("branches") instanceof List<?> branches) || branches.isEmpty())
                throw invalid(where + ".branches must be a non-empty array.");
            Set<String> keys = new LinkedHashSet<>();
            Set<String> targets = new LinkedHashSet<>();
            for (Object item : branches) {
                if (!(item instanceof Map<?, ?> branch) || !branch.keySet().equals(Set.of("key", "stepId")))
                    throw invalid(where + ".branches entries need exactly key and stepId.");
                if (!(branch.get("key") instanceof String key) || key.isBlank() || key.length() > 64
                        || !key.equals(key.trim()))
                    throw invalid(where + ".branches.key must be trimmed text of 1 to 64 characters.");
                if (!keys.add(key.toLowerCase(Locale.ROOT)))
                    throw invalid(where + ".branches has a duplicate key '" + key + "'.");
                if (!(branch.get("stepId") instanceof String target) || !deps.containsKey(target))
                    throw invalid(where + ".branches.stepId names an unknown step '" + branch.get("stepId") + "'.");
                if (!targets.add(target))
                    throw invalid(where + ".branches repeats step '" + target + "'.");
                if (!deps.get(target).equals(List.of(id)))
                    throw invalid(where + " branch '" + target + "' must depend only on '" + id + "'.");
            }
            if (!(route.get("default") instanceof String fallback) || !branches.stream().anyMatch(
                    b -> ((Map<?, ?>) b).get("key").equals(fallback)))
                throw invalid(where + ".default must name one of its keys.");
            for (var entry : deps.entrySet()) {
                if (entry.getValue().contains(id) && !targets.contains(entry.getKey()))
                    throw invalid(where + ".branches is missing successor '" + entry.getKey() + "'.");
            }
            routes.put(id, route);
        }
        Map<String, List<String>> next = new LinkedHashMap<>();
        deps.forEach((id, parents) -> parents.forEach(p -> next.computeIfAbsent(p, k -> new ArrayList<>()).add(id)));
        List<FlowGraph.Loop> loops = new ArrayList<>();
        if (definition.get("loops") instanceof List<?> entries) {
            for (Object raw : entries) {
                Map<?, ?> loop = (Map<?, ?>) raw;
                loops.add(new FlowGraph.Loop((String) loop.get("id"), (String) loop.get("sourceStepId"),
                        (String) loop.get("targetStepId")));
            }
        }
        List<String> problems = repetitionProblems(routes.keySet(), loops, FlowGateValidator.returns(steps), next, deps,
                id -> "'" + id + "'");
        if (!problems.isEmpty())
            throw invalid(problems.get(0));
    }

    static List<String> repetitionProblems(Set<String> routers, List<FlowGraph.Loop> loops,
            List<FlowGraph.Loop> returns,
            Map<String, List<String>> next, Map<String, List<String>> deps, Function<String, String> label) {
        List<String> problems = new ArrayList<>();
        for (List<FlowGraph.Loop> group : List.of(loops, returns)) {
            for (FlowGraph.Loop loop : group) {
                Set<String> body = FlowGraph.loopBody(loop, next, deps);
                for (String router : routers) {
                    if (body.contains(router)
                            && next.getOrDefault(router, List.of()).stream().anyMatch(body::contains)) {
                        boolean back = group == returns;
                        problems.add("The " + (back ? "way back" : "loop") + " from " + label.apply(loop.sourceStepId())
                                + " back to " + label.apply(loop.targetStepId()) + " repeats the branches of "
                                + label.apply(router)
                                + ": put the router before or after the " + (back ? "way back" : "loop") + ".");
                    }
                }
            }
        }
        return problems;
    }

    private static FluxorException invalid(String message) {
        return new FluxorException("invalid_flow_definition", message, 422);
    }
}
