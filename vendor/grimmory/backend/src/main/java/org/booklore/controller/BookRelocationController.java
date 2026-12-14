package org.booklore.controller;

import lombok.RequiredArgsConstructor;
import org.booklore.model.dto.BookLoreUser;
import org.booklore.model.dto.Library;
import org.booklore.service.file.GuardedBookRelocation;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static org.springframework.http.HttpStatus.FORBIDDEN;

@RestController
@RequestMapping("/api/v1/files/relocation")
@PreAuthorize("@securityUtil.isAdmin() or @securityUtil.canManageLibrary()")
@RequiredArgsConstructor
public class BookRelocationController {
    private final GuardedBookRelocation relocation;

    @GetMapping
    public Map<String, Boolean> available(@AuthenticationPrincipal Object principal) {
        scope(principal);
        return Map.of("guardedRelocationV1", relocation.available());
    }

    @PostMapping("/preview")
    public GuardedBookRelocation.Preview preview(@AuthenticationPrincipal Object principal,
                                                 @RequestBody GuardedBookRelocation.Request request) {
        return relocation.preview(request, scope(principal));
    }

    @PostMapping("/apply")
    public GuardedBookRelocation.Result apply(@AuthenticationPrincipal Object principal,
                                             @RequestBody GuardedBookRelocation.Request request) {
        return relocation.apply(request, scope(principal));
    }

    static Set<Long> scope(Object principal) {
        if (!(principal instanceof BookLoreUser user) || user.getPermissions().isDemoUser() ||
                (!user.getPermissions().isAdmin() && !user.getPermissions().isCanManageLibrary()))
            throw new ResponseStatusException(FORBIDDEN);
        if (user.getPermissions().isAdmin()) return null;
        if (user.getAssignedLibraries() == null) return Set.of();
        return user.getAssignedLibraries().stream().map(Library::getId).collect(Collectors.toUnmodifiableSet());
    }
}

