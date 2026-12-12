package com.javadaba.platform.action;

import com.javadaba.platform.shared.Cost;

import java.util.Map;
import java.util.Optional;

public interface ActionContext {

    <I, O> Optional<Action<I, O>> resolve(ActionId actionId);

    Map<String, Object> attributes();

    /**
     * What this run of the Action really cost, in Tokens J, when it can measure it (JAVA-2768):
     * an Action backed by paid providers reports its consumption plus its surcharge here, and the
     * gateway charges that instead of the descriptor's {@code baseCost}, with no margin on top (the
     * surcharge is the margin). Not calling it keeps the fixed price. Outside the gateway it does
     * nothing.
     */
    default void meter(Cost cost) {
    }

    static ActionContext empty() {
        return EmptyActionContext.INSTANCE;
    }
}
