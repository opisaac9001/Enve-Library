package org.booklore.service.file;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.booklore.mapper.LibraryMapper;
import org.booklore.repository.LibraryRepository;
import org.booklore.service.monitoring.MonitoringRegistrationService;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.util.Set;
import java.util.function.Supplier;

import static org.springframework.http.HttpStatus.CONFLICT;

@Slf4j
@Component
@RequiredArgsConstructor
class ManagedFileChanges {
    private final LibraryRepository libraries;
    private final LibraryMapper libraryMapper;
    private final MonitoringRegistrationService monitoring;
    private final TransactionTemplate transaction;

    synchronized <T> T whileMonitoringPaused(Set<Long> affected, Supplier<T> change) {
        var watched = monitoring.getPathsForLibraries(affected);
        try {
            monitoring.unregisterLibraries(affected);
            if (!monitoring.waitForEventsDrainedByPaths(watched, 1000))
                throw new ResponseStatusException(CONFLICT, "A library scan is still processing changes.");
            return change.get();
        } finally {
            for (long library : affected) {
                try {
                    transaction.executeWithoutResult(status -> libraries.findByIdWithPaths(library)
                            .ifPresent(row -> monitoring.registerLibrary(libraryMapper.toLibrary(row))));
                } catch (RuntimeException error) {
                    log.warn("Could not restore monitoring for library {}", library, error);
                }
            }
        }
    }
}

