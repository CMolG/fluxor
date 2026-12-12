package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.Interview;
import com.javadaba.contexts.fluxor.domain.InterviewConsent;
import com.javadaba.contexts.fluxor.domain.ports.InterviewRepository;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.TreeMap;

/** In-memory consents, interviews, and answer rows. */
final class FakeInterviewRepository implements InterviewRepository {
    private final Map<String, InterviewConsent> consents = new HashMap<>();

    private final Map<String, Interview> interviews = new HashMap<>();
    private final Map<UUID, Map<String, Interview.Answer>> rows = new HashMap<>();

    void consent(UUID accountId, String role) {
        grantConsent(InterviewConsent.grant(accountId, role, "Alex", List.of("work on my projects"), "local",
                List.of(), Instant.parse("2026-10-01T00:00:00Z")));
    }

    @Override
    public Optional<InterviewConsent> findCurrentConsent(UUID accountId, String role) {
        return Optional.ofNullable(consents.get(accountId + "/" + role));
    }

    @Override
    public void grantConsent(InterviewConsent consent) {
        consents.put(consent.accountId() + "/" + consent.role(), consent);
    }

    @Override
    public void withdrawConsent(UUID accountId, String role, Instant at) {
        consents.remove(accountId + "/" + role);
        deleteInterview(accountId, role);
    }

    @Override
    public Optional<Interview> findInterview(UUID accountId, String role) {
        return Optional.ofNullable(interviews.get(accountId + "/" + role));
    }

    @Override
    public Interview ensureInterview(Interview interview) {
        return interviews.computeIfAbsent(interview.accountId() + "/" + interview.role(), ignored -> interview);
    }

    @Override
    public List<Interview.Answer> findAnswers(UUID interviewId) {
        return List.copyOf(rows.getOrDefault(interviewId, Map.of()).values());
    }

    @Override
    public void saveAnswer(UUID interviewId, Interview.Answer answer, Instant at) {
        saveAnswers(interviewId, List.of(answer), at, true);
    }

    @Override
    public void saveAnswers(UUID interviewId, List<Interview.Answer> answers, Instant at, boolean replace) {
        Map<String, Interview.Answer> saved = rows.computeIfAbsent(interviewId, ignored -> new TreeMap<>());
        for (Interview.Answer answer : answers) {
            saved.merge(answer.questionId(), answer, (previous, next) -> replace ? next : previous);
        }
    }

    @Override
    public void deleteInterview(UUID accountId, String role) {
        findInterview(accountId, role).ifPresent(interview -> rows.remove(interview.id()));
        interviews.remove(accountId + "/" + role);
    }
}
