package com.javadaba.contexts.fluxor.application.fakes;

import com.javadaba.contexts.fluxor.domain.ports.FlowDrafter;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Scripted drafter: answers its queue in order, empty once it runs out, and remembers the reasons it was given. */
public final class InMemoryFlowDrafter implements FlowDrafter {

    private final List<Optional<Map<String, Object>>> answers;
    public final List<String> reasons = new ArrayList<>();
    public boolean available = true;

    @SafeVarargs
    public InMemoryFlowDrafter(Optional<Map<String, Object>>... answers) {
        this.answers = new ArrayList<>(List.of(answers));
    }

    @Override
    public boolean isAvailable() {
        return available;
    }

    @Override
    public Optional<Map<String, Object>> draft(String sentence, String invalidReason) {
        reasons.add(invalidReason);
        return answers.isEmpty() ? Optional.empty() : answers.remove(0);
    }
}
