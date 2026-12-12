package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.ports.RoleDownloadRepository;
import com.javadaba.contexts.fluxor.domain.ports.RoleDownloadRepository.Source;
import jakarta.enterprise.context.ApplicationScoped;

import java.util.Map;
import java.util.regex.Pattern;

/**
 * The public roles catalog's download counts (card://JAVA-2282). A count is real or absent: it only
 * moves when a download is reported, the id must look like a role's (so the table cannot be filled
 * with arbitrary text), and the number of distinct counters is capped.
 */
@ApplicationScoped
public class RoleDownloads {

    static final int MAX_ROLES = 500;
    private static final Pattern ROLE_ID = Pattern.compile("[a-z0-9][a-z0-9-]{0,79}");

    private final RoleDownloadRepository repository;

    public RoleDownloads(RoleDownloadRepository repository) {
        this.repository = repository;
    }

    /** Counts one download. False when the id is not a role id, or the cap on distinct roles is reached. */
    public boolean record(Source source, String roleId) {
        return roleId != null && ROLE_ID.matcher(roleId).matches() && repository.increment(source, roleId, MAX_ROLES);
    }

    /** Every role downloaded at least once, with its count. */
    public Map<String, Long> counts(Source source) {
        return repository.counts(source);
    }
}
