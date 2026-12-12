package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.HarnessProject;
import com.javadaba.contexts.fluxor.domain.HarnessProjectItem;
import com.javadaba.contexts.fluxor.domain.ports.HarnessOwnItemRepository;
import com.javadaba.contexts.fluxor.domain.ports.HarnessOwnItemRepository.MarketFollower;
import com.javadaba.contexts.fluxor.domain.ports.HarnessRepository;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Moves the projects that follow a market item to its newest catalog row (card://JAVA-2325), as one
 * revision per project. It runs at app-api start, after Liquibase applied the seeds, so a deploy that
 * ships a new market version reaches the machines at their next pull. Each move is a concrete pin,
 * so a revision stays reproducible and a rollback is a pin.
 */
@ApplicationScoped
public class HarnessFollowService {

    private final HarnessRepository catalog;
    private final HarnessOwnItemRepository own;

    @Inject
    public HarnessFollowService(HarnessRepository catalog, HarnessOwnItemRepository own) {
        this.catalog = catalog;
        this.own = own;
    }

    /** What one run did. */
    public record Result(int projects, int moved, int held) {
    }

    public Result catchUp(Consumer<String> info, Consumer<String> warn) {
        Map<UUID, List<MarketFollower>> byProject = new LinkedHashMap<>();
        int held = 0;
        for (MarketFollower f : own.marketFollowersBehind()) {
            if (below(f.newestMarketVersion(), f.pinnedMarketVersion())) {
                held++;
                warn.accept("harness-follow held project=" + f.item().projectId() + " item=" + f.item().itemKey()
                        + " pinned=" + f.item().itemVersion() + "(" + f.pinnedMarketVersion() + ") newest="
                        + f.newestVersion() + "(" + f.newestMarketVersion() + ") is an older market version");
                continue;
            }
            byProject.computeIfAbsent(f.item().projectId(), id -> new ArrayList<>()).add(f);
        }
        int projects = 0;
        int moved = 0;
        for (Map.Entry<UUID, List<MarketFollower>> entry : byProject.entrySet()) {
            long revision = commit(entry.getKey(), entry.getValue());
            if (revision > 0) {
                projects++;
                moved += entry.getValue().size();
                info.accept("harness-follow moved project=" + entry.getKey() + " revision=" + revision + " items="
                        + String.join(",", entry.getValue().stream().map(f -> f.item().itemKey() + ":"
                                + f.item().itemVersion() + "->" + f.newestVersion() + "(" + f.newestMarketVersion()
                                + ")").toList()));
            }
        }
        info.accept("harness-follow done projects=" + projects + " moved=" + moved + " held=" + held);
        return new Result(projects, moved, held);
    }

    /** The revision written, or 0 when the project changed twice meanwhile (the next start catches up). */
    private long commit(UUID projectId, List<MarketFollower> moves) {
        for (int attempt = 0; attempt < 2; attempt++) {
            HarnessProject project = catalog.findProject(projectId).orElse(null);
            if (project == null) {
                return 0;
            }
            long next = project.revision() + 1;
            List<HarnessProjectItem> writes = moves.stream().map(f -> new HarnessProjectItem(projectId,
                    f.item().itemKey(), f.newestVersion(), f.item().params(), next, null, true)).toList();
            if (catalog.commit(projectId, project.revision(), next, writes)) {
                return next;
            }
        }
        return 0;
    }

    /** True when {@code a} is a lower dotted number than {@code b}; an unknown version never holds a move. */
    static boolean below(String a, String b) {
        if (a == null || b == null) {
            return false;
        }
        String[] x = a.split("[.]");
        String[] y = b.split("[.]");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? number(x[i]) : 0;
            int q = i < y.length ? number(y[i]) : 0;
            if (p != q) {
                return p < q;
            }
        }
        return false;
    }

    private static int number(String part) {
        String digits = part.replaceAll("[^0-9].*$", "");
        return digits.isEmpty() ? 0 : Integer.parseInt(digits);
    }
}
