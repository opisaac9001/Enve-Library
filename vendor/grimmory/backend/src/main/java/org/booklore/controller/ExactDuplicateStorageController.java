package org.booklore.controller;

import lombok.RequiredArgsConstructor;
import org.booklore.model.dto.BookLoreUser;
import org.booklore.service.file.ExactDuplicateStorage;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.Set;

import static org.springframework.http.HttpStatus.FORBIDDEN;

@RestController
@RequestMapping("/api/v1/files/exact-duplicates")
@PreAuthorize("@securityUtil.isAdmin() or @securityUtil.canManageLibrary()")
@RequiredArgsConstructor
public class ExactDuplicateStorageController {
    private final ExactDuplicateStorage storage;

    @GetMapping
    public Map<String, Boolean> available(@AuthenticationPrincipal Object principal) {
        scope(principal);
        return Map.of("copyOnWriteV1", storage.available());
    }

    @PostMapping("/preview")
    public ExactDuplicateStorage.Result preview(@AuthenticationPrincipal Object principal,
                                                @RequestBody ExactDuplicateStorage.Request request) {
        return storage.preview(request, scope(principal));
    }

    @PostMapping("/apply")
    public ExactDuplicateStorage.Result apply(@AuthenticationPrincipal Object principal,
                                              @RequestBody ExactDuplicateStorage.Request request) {
        return storage.apply(request, scope(principal));
    }

    private static Set<Long> scope(Object principal) {
        var scope = BookRelocationController.scope(principal);
        if (scope != null && !((BookLoreUser) principal).getPermissions().isCanDownload())
            throw new ResponseStatusException(FORBIDDEN);
        return scope;
    }
}

