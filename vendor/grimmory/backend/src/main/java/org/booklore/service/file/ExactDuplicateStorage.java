package org.booklore.service.file;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.booklore.config.AppProperties;
import org.booklore.model.entity.BookFileEntity;
import org.booklore.model.enums.BookFileType;
import org.booklore.repository.BookRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.FileTime;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.READ;
import static org.springframework.http.HttpStatus.*;

@Slf4j
@Service
@RequiredArgsConstructor
public class ExactDuplicateStorage {
    private static final long MAX_BYTES = 128L * 1024 * 1024;
    private static final Optional<CopyOnWriteFiles> NATIVE = CopyOnWriteFiles.supported();

    private final AppProperties properties;
    private final BookRepository books;
    private final ManagedFileChanges fileChanges;
    private final TransactionTemplate transaction;

    public record Request(Long sourceId, Long targetId, String revision) {}

    public record Result(String status, Long bytes, String revision, String reason) {}

    private record FileState(Object key, long size, FileTime modified, int mode, int owner, int group) {}

    private record ManagedFile(long bookId, long fileId, long library, Path root, Path path,
                               BookFileType format, String extension, FileState state) {}

    private record Pair(ManagedFile source, ManagedFile target, String revision) {}

    public boolean available() {
        return properties.isLocalStorage() && NATIVE.isPresent();
    }

    public Result preview(Request request, Set<Long> scope) {
        if (!available()) return unavailable("Copy-on-write storage is unavailable on this server.");
        try {
            Pair pair = inspect(request, scope);
            return new Result("ready", pair.target().state().size(), pair.revision(), null);
        } catch (IOException | InvalidPathException error) {
            return unavailable("Choose byte-identical single-file books on the same local volume.");
        }
    }

    public synchronized Result apply(Request request, Set<Long> scope) {
        if (!available()) return unavailable("Copy-on-write storage is unavailable on this server.");
        try {
            Pair pair = inspect(request, scope);
            if (!pair.revision().equals(request.revision()))
                throw new ResponseStatusException(CONFLICT, "The copies changed. Review them again.");
            Set<Long> affected = pair.source().library() == pair.target().library() ? Set.of(pair.source().library())
                    : Set.of(pair.source().library(), pair.target().library());
            return fileChanges.whileMonitoringPaused(affected, () -> {
                try {
                    Pair latest = inspect(request, scope);
                    if (!pair.revision().equals(latest.revision()))
                        throw new ResponseStatusException(CONFLICT, "The copies changed. Review them again.");
                    return consolidate(latest, NATIVE.orElseThrow());
                } catch (IOException error) {
                    return unavailable("The original files changed or the volume is unavailable.");
                }
            });
        } catch (IOException | InvalidPathException error) {
            return unavailable("The copies changed or are no longer eligible. Review them again.");
        }
    }

    private Result consolidate(Pair pair, CopyOnWriteFiles nativeFiles) throws IOException {
        ManagedFile source = pair.source();
        ManagedFile target = pair.target();
        verifyOriginals(pair);
        Path parent = target.path().getParent();
        Path scratch = Files.createTempDirectory(parent, ".enve-dedup-");
        Path stage = scratch.resolve("original");
        boolean exchanged = false;
        boolean eraseScratch = true;
        try {
            nativeFiles.cloneWithAttributes(source.path(), target.path(), stage);
            FileState cloned = state(stage);
            if (cloned.key().equals(source.state().key()) || cloned.key().equals(target.state().key()) ||
                    !sameAttributes(cloned, target.state()) || Files.mismatch(stage, target.path()) != -1)
                throw new IOException("The clone could not be verified");
            sync(stage);
            verifyOriginals(pair);
            nativeFiles.swap(target.path(), stage);
            exchanged = true;
            if (!cloned.equals(state(target.path())) || !target.state().equals(state(stage)) ||
                    Files.mismatch(target.path(), stage) != -1)
                throw new IOException("The original changed during the exchange");
            sync(parent);
            sync(scratch);
            Files.delete(stage);
            return new Result("consolidated", cloned.size(), null, null);
        } catch (IOException error) {
            if (!exchanged) {
                log.debug("Could not consolidate exact duplicate {} from {}", target.bookId(), source.bookId(), error);
                return unavailable("The volume could not safely share storage for these files.");
            }
            eraseScratch = false;
            log.warn("Kept the staged duplicate for book {} after exchange at {}", target.bookId(), scratch, error);
            return new Result("review", null, null,
                    "The original was kept in a hidden staging folder. Check the library server log before retrying.");
        } finally {
            if (eraseScratch) {
                try {
                    Files.deleteIfExists(stage);
                    Files.delete(scratch);
                } catch (IOException error) {
                    log.warn("Could not remove duplicate staging folder {}", scratch, error);
                }
            }
        }
    }

    private Pair inspect(Request request, Set<Long> scope) throws IOException {
        if (request.sourceId() == null || request.targetId() == null || request.sourceId() < 1 ||
                request.targetId() < 1 || request.sourceId().equals(request.targetId()))
            throw new ResponseStatusException(BAD_REQUEST, "Choose two distinct books.");
        var records = transaction.execute(status -> new ManagedFile[]{
                managed(request.sourceId(), scope), managed(request.targetId(), scope)
        });
        ManagedFile source = records[0];
        ManagedFile target = records[1];
        if (source == null || target == null || source.format() != target.format() ||
                !source.extension().equals(target.extension()) || !sameAttributesForComparison(source, target) ||
                !Files.getFileStore(source.path()).equals(Files.getFileStore(target.path())))
            throw new IOException("Ineligible pair");
        var pair = new Pair(source, target, digest(source + "|" + target));
        verifyOriginals(pair);
        return pair;
    }

    private ManagedFile managed(long id, Set<Long> scope) {
        var book = books.findByIdWithBookFiles(id).orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
        long library = book.getLibrary().getId();
        if (scope != null && !scope.contains(library)) throw new ResponseStatusException(NOT_FOUND);
        var files = book.getBookFiles().stream().filter(BookFileEntity::isBook).toList();
        if (files.size() != 1 || files.getFirst().isFolderBased() || book.getLibraryPath() == null) return null;
        var file = files.getFirst();
        try {
            Path root = Path.of(book.getLibraryPath().getPath()).toRealPath();
            Path path = root.resolve(file.getFileSubPath()).resolve(file.getFileName()).normalize();
            validatePath(root, path);
            String name = path.getFileName().toString();
            int dot = name.lastIndexOf('.');
            return new ManagedFile(id, file.getId(), library, root, path, file.getBookType(),
                    dot >= 0 ? name.substring(dot).toLowerCase(Locale.ROOT) : "", state(path));
        } catch (IOException | InvalidPathException error) {
            return null;
        }
    }

    private static void validatePath(Path root, Path file) throws IOException {
        if (!file.startsWith(root) || file.equals(root) || !file.toRealPath().equals(file))
            throw new IOException("The file path must be local and cannot contain symbolic links");
    }

    private static void verifyOriginals(Pair pair) throws IOException {
        var source = pair.source();
        var target = pair.target();
        validatePath(source.root(), source.path());
        validatePath(target.root(), target.path());
        if (!source.state().equals(state(source.path())) || !target.state().equals(state(target.path())) ||
                Files.mismatch(source.path(), target.path()) != -1 ||
                !source.state().equals(state(source.path())) || !target.state().equals(state(target.path())))
            throw new IOException("The files changed");
    }

    private static FileState state(Path path) throws IOException {
        var attrs = Files.readAttributes(path, "unix:size,isRegularFile,fileKey,lastModifiedTime,mode,uid,gid", NOFOLLOW_LINKS);
        if (!Boolean.TRUE.equals(attrs.get("isRegularFile")) || attrs.get("fileKey") == null)
            throw new IOException("The path is not an identifiable regular file");
        return new FileState(attrs.get("fileKey"), (long) attrs.get("size"), (FileTime) attrs.get("lastModifiedTime"),
                (int) attrs.get("mode"), (int) attrs.get("uid"), (int) attrs.get("gid"));
    }

    private static boolean sameAttributesForComparison(ManagedFile source, ManagedFile target) {
        var first = source.state();
        var second = target.state();
        return !first.key().equals(second.key()) && first.size() > 0 && first.size() <= MAX_BYTES &&
                first.size() == second.size();
    }

    private static boolean sameAttributes(FileState clone, FileState original) {
        return clone.size() == original.size() && clone.modified().equals(original.modified()) &&
                clone.mode() == original.mode() && clone.owner() == original.owner() && clone.group() == original.group();
    }

    private static void sync(Path path) throws IOException {
        try (FileChannel channel = FileChannel.open(path, READ, NOFOLLOW_LINKS)) {
            channel.force(true);
        }
    }

    private static String digest(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException(error);
        }
    }

    private static Result unavailable(String reason) {
        return new Result("unavailable", null, null, reason);
    }
}

