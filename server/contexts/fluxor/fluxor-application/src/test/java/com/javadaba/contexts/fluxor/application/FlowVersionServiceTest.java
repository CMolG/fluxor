package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.application.fakes.InMemoryFlowVersionRepository;
import com.javadaba.contexts.fluxor.domain.FlowOrigin;
import com.javadaba.contexts.fluxor.domain.FlowStatus;
import com.javadaba.contexts.fluxor.domain.FlowVersion;
import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.FluxorFlow;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** card://JAVA-2403: releasing freezes the flow's content under a number, and later edits leave it alone. */
class FlowVersionServiceTest {

    private static final Map<String, Object> ONE = Map.of("steps", List.of(Map.of("id", "a", "dependsOn", List.of())));
    private static final Map<String, Object> TWO = Map.of("steps", List.of(
            Map.of("id", "a", "dependsOn", List.of()), Map.of("id", "b", "dependsOn", List.of("a"))));

    private final FakeFluxorFlowRepository flows = new FakeFluxorFlowRepository();
    private final UUID account = UUID.randomUUID();
    private FlowVersionService service;

    @BeforeEach
    void setUp() {
        service = new FlowVersionService(flows, new InMemoryFlowVersionRepository());
    }

    private FluxorFlow flow(Map<String, Object> definition) {
        FluxorFlow flow = new FluxorFlow(UUID.randomUUID(), account, "Triage", definition, null, FlowOrigin.CONSOLE,
                FlowStatus.DRAFT, 1, Instant.now());
        flows.upsert(flow);
        return flow;
    }

    private void edit(FluxorFlow flow, Map<String, Object> definition) {
        flows.upsert(new FluxorFlow(flow.id(), account, flow.name(), definition, null, flow.origin(), flow.status(),
                flow.version() + 1, Instant.now()));
    }

    @Test
    void releasesNumberFromOneAndFreezesTheContentWhileTheFlowIsEdited() {
        FluxorFlow flow = flow(ONE);
        assertThat(service.release(account, flow.id()).number()).isEqualTo(1);

        edit(flow, TWO);
        assertThat(service.release(account, flow.id()).number()).isEqualTo(2);

        edit(flow, Map.of("steps", List.of()));
        List<FlowVersion> listed = service.list(account, flow.id());
        assertThat(listed).extracting(FlowVersion::number).containsExactly(2, 1);
        assertThat(listed.get(1).definition()).isEqualTo(ONE);
        assertThat(listed.get(0).definition()).isEqualTo(TWO);
    }

    @Test
    void anUnchangedFlowHasNothingNewToRelease() {
        FluxorFlow flow = flow(ONE);
        service.release(account, flow.id());
        assertThatThrownBy(() -> service.release(account, flow.id()))
                .isInstanceOfSatisfying(FluxorException.class,
                        e -> assertThat(e.code()).isEqualTo("nothing_new_to_release"));
    }

    @Test
    void aFlowThatDoesNotCompileHasNothingToRelease() {
        FluxorFlow flow = flow(null);
        assertThatThrownBy(() -> service.release(account, flow.id()))
                .isInstanceOfSatisfying(FluxorException.class,
                        e -> assertThat(e.code()).isEqualTo("flow_not_compilable"));
    }

    @Test
    void anotherAccountsFlowIsNotFound() {
        FluxorFlow flow = flow(ONE);
        assertThatThrownBy(() -> service.release(UUID.randomUUID(), flow.id()))
                .isInstanceOfSatisfying(FluxorException.class, e -> assertThat(e.httpStatus()).isEqualTo(404));
        assertThatThrownBy(() -> service.list(UUID.randomUUID(), flow.id())).isInstanceOf(FluxorException.class);
    }
}
