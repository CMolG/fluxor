package com.javadaba.contexts.fluxor.domain;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** The human-gate rules of a {@code fluxor-flow} document ({@code doc://contracts/fluxor-flow}, ADR 0053). */
final class FlowGateValidator {

    private FlowGateValidator() {
    }

    static Set<String> gateIds(List<Object> steps) {
        Set<String> gates = new LinkedHashSet<>();
        for (Object raw : steps) {
            Map<?, ?> step = (Map<?, ?>) raw;
            if (FlowGraph.GATE_TYPE.equals(step.get("type"))) {
                gates.add((String) step.get("id"));
            }
        }
        return gates;
    }

    /** The way back of each gate that has one, as the graph reads it: a loop from the gate to its target. */
    static List<FlowGraph.Loop> returns(List<Object> steps) {
        List<FlowGraph.Loop> returns = new ArrayList<>();
        for (Object raw : steps) {
            Map<?, ?> step = (Map<?, ?>) raw;
            if (step.get("gate") instanceof Map<?, ?> gate && gate.get("requestChangesTo") instanceof String target) {
                returns.add(new FlowGraph.Loop("gate-return:" + step.get("id"), (String) step.get("id"), target));
            }
        }
        return returns;
    }

    /**
     * A human gate (ADR 0053) states {@code version "2"}, carries a {@code gate} object and a question, and
     * takes no tools, model or instructions; no other step carries a {@code gate}. Its way back, when it has
     * one, names an earlier step and a round limit.
     */
    static void validate(Map<String, Object> definition, List<Object> steps,
            Map<String, List<String>> dependsOnById) {
        for (Object raw : steps) {
            Map<?, ?> step = (Map<?, ?>) raw;
            String id = (String) step.get("id");
            String where = "steps[id=" + id + "].gate";
            if (!FlowGraph.GATE_TYPE.equals(step.get("type"))) {
                if (step.get("gate") != null) {
                    throw invalid("Step '" + id + "' has a 'gate' but is not a human gate");
                }
                continue;
            }
            if (!FlowCompiler.GATE_FORMAT_VERSION.equals(definition.get("version"))) {
                throw invalid("Step '" + id + "' is a human gate, which needs \"version\": \"2\".");
            }
            if (!(step.get("prompt") instanceof String prompt) || prompt.isBlank()) {
                throw invalid("Step '" + id + "' is a human gate: its 'prompt' is the question and must not be blank");
            }
            if ((step.get("tools") instanceof List<?> tools && !tools.isEmpty()) || step.get("model") != null
                    || step.get("systemPrompt") != null || step.get("contract") != null) {
                throw invalid("Step '" + id + "' is a human gate: it takes no tools, model, systemPrompt or contract");
            }
            if (!(step.get("gate") instanceof Map<?, ?> gate)) {
                throw invalid(where + " is required on a human gate and must be an object");
            }
            for (Object key : gate.keySet()) {
                if (!Set.of("approvers", "requestChangesTo", "maxRounds", "remindAfterDays").contains(key)) {
                    throw invalid(where + " has an unknown field '" + key + "'");
                }
            }
            if (!"starter".equals(gate.get("approvers")) && !"project".equals(gate.get("approvers"))) {
                throw invalid(where + ".approvers must be \"starter\" or \"project\"");
            }
            if (gate.get("remindAfterDays") != null && !(gate.get("remindAfterDays") instanceof Integer days
                    && days >= 1 && days <= FlowGraph.GATE_MAX_REMIND_DAYS)) {
                throw invalid(where + ".remindAfterDays must be a whole number from 1 to "
                        + FlowGraph.GATE_MAX_REMIND_DAYS);
            }
            Object back = gate.get("requestChangesTo");
            if (back == null) {
                if (gate.get("maxRounds") != null) {
                    throw invalid(where + ".maxRounds needs requestChangesTo: without a way back there are no rounds");
                }
                continue;
            }
            if (!(back instanceof String target) || !dependsOnById.containsKey(target)) {
                throw invalid(where + ".requestChangesTo must be the id of one of the flow's steps");
            }
            if (!(gate.get("maxRounds") instanceof Integer rounds) || rounds < 1
                    || rounds > FlowGraph.GATE_MAX_ROUNDS) {
                throw invalid(where + ".maxRounds must be a whole number from 1 to " + FlowGraph.GATE_MAX_ROUNDS
                        + " when requestChangesTo is set");
            }
            if (target.equals(id) || !FlowGraph.reachable(id, dependsOnById).contains(target)) {
                throw invalid("Gate '" + id + "' sends changes back to '" + target
                        + "', which does not come before it: pick an earlier step.");
            }
        }
    }

    private static FluxorException invalid(String message) {
        return new FluxorException("invalid_flow_definition", message, 422);
    }
}
