package com.javadaba.contexts.fluxor.application;

import jakarta.enterprise.event.Event;

import java.util.UUID;
import java.util.logging.Level;
import java.util.logging.Logger;

/** An account created a harness project (JAVA-3012). Fired after the write; carries the account and nothing else. */
public record HarnessProjectCreated(UUID accountId) {

    private static final Logger LOG = Logger.getLogger(HarnessProjectCreated.class.getName());

    /** Tells the observers; a missing bus or an observer that fails never fails the write. */
    static void tell(Event<HarnessProjectCreated> bus, UUID accountId) {
        if (bus == null) {
            return;
        }
        try {
            bus.fire(new HarnessProjectCreated(accountId));
        } catch (RuntimeException ex) {
            LOG.log(Level.WARNING, "A project-created observer failed", ex);
        }
    }
}
