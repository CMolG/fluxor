package com.javadaba.contexts.fluxor.application;

import com.javadaba.contexts.fluxor.domain.FluxorException;
import com.javadaba.contexts.fluxor.domain.InterviewConsent;
import jakarta.enterprise.context.ApplicationScoped;

/** Local has no consent registry. A client cannot start an interview or publish a personal pack here. */
@ApplicationScoped
public class InterviewLegalService {
    public InterviewService.Statement statement() {
        throw new FluxorException("feature_unavailable_in_local", "Personal interviews require Fluxor Cloud", 501);
    }

    public boolean admits(InterviewConsent consent) {
        return false;
    }
}
