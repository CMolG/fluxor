package com.javadaba.contexts.fluxor.application;

import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The relay's room-per-account rules, with no socket and no wait (card://JAVA-2544): an
 * account's event reaches that account's listeners and nobody else's (JAVA-2001), and closing a
 * subscription stops delivery.
 */
class RelayBroadcasterTest {

    private final RelayBroadcaster relay = new RelayBroadcaster();

    @Test
    void anotherAccountsListenerReceivesNothing() {
        UUID owner = UUID.randomUUID();
        UUID outsider = UUID.randomUUID();
        List<RelayEvent> ownerSeen = new ArrayList<>();
        List<RelayEvent> outsiderSeen = new ArrayList<>();
        relay.subscribe(owner, ownerSeen::add);
        relay.subscribe(outsider, outsiderSeen::add);

        relay.publish(owner, "task.updated", Map.of("title", "Isolated task"));

        assertThat(ownerSeen).hasSize(1);
        assertThat(outsiderSeen).isEmpty();
    }

    @Test
    void everyListenerOfTheAccountReceivesTheEventInOrder() {
        UUID account = UUID.randomUUID();
        List<String> first = new ArrayList<>();
        List<String> second = new ArrayList<>();
        relay.subscribe(account, event -> first.add(event.type()));
        relay.subscribe(account, event -> second.add(event.type()));

        relay.publish(account, "run.opened", Map.of());
        relay.publish(account, "run.event", Map.of());

        assertThat(first).containsExactly("run.opened", "run.event");
        assertThat(second).containsExactly("run.opened", "run.event");
    }

    @Test
    void closingASubscriptionStopsDeliveryAndTheCount() throws Exception {
        UUID account = UUID.randomUUID();
        List<RelayEvent> seen = new ArrayList<>();
        AutoCloseable subscription = relay.subscribe(account, seen::add);
        assertThat(relay.subscriberCount(account)).isEqualTo(1);

        subscription.close();
        relay.publish(account, "task.updated", Map.of());

        assertThat(relay.subscriberCount(account)).isZero();
        assertThat(seen).isEmpty();
    }

    @Test
    void publishingToAnAccountWithNoListenerIsANoOp() {
        relay.publish(UUID.randomUUID(), "task.updated", Map.of());
    }
}
