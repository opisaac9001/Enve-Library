package org.booklore.service.file;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.booklore.config.AppProperties;
import org.booklore.model.entity.BookEntity;
import org.booklore.model.entity.BookFileEntity;
import org.booklore.model.entity.LibraryPathEntity;
import org.booklore.model.enums.BookFileType;
import org.booklore.repository.BookRepository;
import org.booklore.repository.LibraryRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.stream.Stream;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static org.springframework.http.HttpStatus.*;

@Slf4j
@Service
@RequiredArgsConstructor
public class GuardedBookRelocation {
    private static final int MAX_BOOKS = 20;
    private static final int MAX_FILES = 2000;
    private static final int MAX_DEPTH = 24;

    private final AppProperties appProperties;
    private final BookRepository books;
    private final LibraryRepository libraries;
    private final ManagedFileChanges fileChanges;
    private final EntityManager entityManager;
    private final TransactionTemplate transaction;

    public record Request(List<Long> bookIds, Long libraryId, Long folderId, String revision) {}
    public record Item(long id, String title, String status, int fileCount, String destination, String reason) {
        Item withStatus(String next, String explanation) {
            return new Item(id, title, next, fileCount, destination, explanation);
        }
    }
    public record Preview(String revision, List<Item> items) {}
    public record Result(List<Item> items) {}

    private record FileState(long size, long modified, Object key) {}
    private record Transfer(Path from, Path to, FileState expected, boolean keepSource) {}
    private record CatalogFile(long id, String name, String originalSubpath, String newSubpath, boolean folder) {}
    private record Destination(long library, long folder, Path root, Object key, List<BookFileType> formats) {}
    private record ManagedRoot(long id, Path path, Object key) {}
    private record BookMove(Item item, long library, long folder, Path sourceRoot, Path target,
                            List<CatalogFile> files, List<Transfer> copies, List<Path> directories) {}
    private record Plan(Destination destination, List<BookMove> books, String revision) {}

    public boolean available() {
        return appProperties.isLocalStorage();
    }

    public Preview preview(Request request, Set<Long> scope) {
        Plan plan = prepare(request, scope);
        return new Preview(plan.revision(), plan.books().stream().map(BookMove::item).toList());
    }

    public synchronized Result apply(Request request, Set<Long> scope) {
        Plan plan = prepare(request, scope);
        require(plan.revision().equals(request.revision()), CONFLICT, "The move preview has changed. Review it again.");
        var ready = plan.books().stream().filter(book -> "ready".equals(book.item().status())).toList();
        if (ready.isEmpty()) return new Result(plan.books().stream().map(BookMove::item).toList());
        Set<Long> affected = new HashSet<>();
        affected.add(plan.destination().library());
        ready.forEach(book -> affected.add(book.library()));
        return fileChanges.whileMonitoringPaused(affected, () -> new Result(plan.books().stream()
                .map(book -> "ready".equals(book.item().status()) ? relocate(book, plan.destination()) : book.item())
                .toList()));
    }

    private Plan prepare(Request request, Set<Long> scope) {
        require(available(), CONFLICT, "File relocation requires local Grimmory storage.");
        require(request != null && request.libraryId() != null && request.libraryId() > 0 &&
                request.folderId() != null && request.folderId() > 0 && request.bookIds() != null &&
                !request.bookIds().isEmpty() && request.bookIds().size() <= MAX_BOOKS &&
                request.bookIds().stream().allMatch(id -> id != null && id > 0) &&
                new HashSet<>(request.bookIds()).size() == request.bookIds().size(), BAD_REQUEST,
                "Choose a destination and up to 20 distinct books.");
        return transaction.execute(status -> {
            require(scope == null || scope.contains(request.libraryId()), NOT_FOUND, "The destination library is unavailable.");
            Destination target = destination(request.libraryId(), request.folderId());
            List<ManagedRoot> roots = managedRoots();
            List<BookMove> moves = request.bookIds().stream().map(id -> inspect(id, target, scope, roots)).toList();
            return new Plan(target, moves, digest(target + "|" + moves));
        });
    }

    private Destination destination(long library, long folder) {
        var row = libraries.findByIdWithPaths(library).orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
        LibraryPathEntity path = row.getLibraryPaths().stream().filter(p -> p.getId() == folder)
                .findFirst().orElseThrow(() -> new ResponseStatusException(NOT_FOUND));
        try {
            Path root = Path.of(path.getPath()).toRealPath();
            var attrs = Files.readAttributes(root, BasicFileAttributes.class, NOFOLLOW_LINKS);
            require(attrs.isDirectory(), CONFLICT, "The destination folder is unavailable.");
            List<BookFileType> formats = row.getAllowedFormats();
            return new Destination(library, folder, root, attrs.fileKey(), formats == null ? List.of() : List.copyOf(formats));
        } catch (IOException error) {
            throw new ResponseStatusException(CONFLICT, "The destination folder is unavailable.");
        }
    }

    private BookMove inspect(long id, Destination target, Set<Long> scope, List<ManagedRoot> roots) {
        var optional = books.findByIdWithBookFiles(id).filter(book -> scope == null || scope.contains(book.getLibrary().getId()));
        if (optional.isEmpty()) return blocked(id, "Book " + id, "unavailable", "The book is no longer in the catalog.", null, 0);
        BookEntity book = optional.get();
        String title = book.getMetadata() == null ? null : book.getMetadata().getTitle();
        if (title == null || title.isBlank()) title = "Book " + id;
        final String display = title;
        String name = id + " " + title.replaceAll("[^\\p{L}\\p{N} ._-]", "_").strip().replaceAll("[ .]+$", "");
        int length = name.offsetByCodePoints(0, Math.min(55, name.codePointCount(0, name.length())));
        String folderName = name.substring(0, length).replaceAll("[ .]+$", "");
        Path targetDirectory = target.root().resolve(folderName);
        List<BookFileEntity> files = book.getBookFiles().stream().sorted(Comparator.comparing(BookFileEntity::getId)).toList();
        if (book.getLibraryPath() == null || files.isEmpty())
            return blocked(id, display, "unavailable", "There are no indexed files to move.", folderName, 0);
        if (files.size() > MAX_FILES || (!target.formats().isEmpty() && files.stream().filter(BookFileEntity::isBook)
                .anyMatch(file -> !target.formats().contains(file.getBookType()))))
            return blocked(id, display, "unavailable", "The destination does not accept the book’s file count or formats.", folderName, files.size());
        try {
            Path root = Path.of(book.getLibraryPath().getPath()).toRealPath();
            if (root.equals(target.root()))
                return blocked(id, display, "already-there", "The book is already in this folder.", null, files.size());
            if (overlapping(root, book.getLibraryPath().getId(), roots) || overlapping(target.root(), target.folder(), roots))
                return blocked(id, display, "unavailable", "Source and destination roots overlap.", folderName, files.size());
            if (Files.exists(targetDirectory, NOFOLLOW_LINKS))
                return blocked(id, display, "conflict", "A file or folder already occupies the destination.", folderName, files.size());

            var sources = new LinkedHashMap<BookFileEntity, Path>();
            for (BookFileEntity file : files) {
                Path location = within(root, file.getFileSubPath(), file.getFileName());
                rejectSymbolicLinks(root, location);
                if (file.isFolderBased() ? !Files.isDirectory(location, NOFOLLOW_LINKS) : !Files.isRegularFile(location, NOFOLLOW_LINKS))
                    return blocked(id, display, "unavailable", "An indexed source file is unavailable.", folderName, files.size());
                if (insideOtherRoot(root, location, book.getLibraryPath().getId(), roots) ||
                        sharedSource(book, root, location, file.isFolderBased()))
                    return blocked(id, display, "conflict", "A source file or directory belongs to another catalog record.", folderName, files.size());
                sources.put(file, location);
            }
            Path parent = commonParent(root, sources.values());
            Set<Path> directories = new TreeSet<>();
            Map<Path, Transfer> copies = new TreeMap<>();
            var layout = new ArrayList<CatalogFile>();
            for (var entry : sources.entrySet()) {
                var file = entry.getKey();
                var from = entry.getValue();
                if (file.isFolderBased()) {
                    try (Stream<Path> children = Files.walk(from, MAX_DEPTH + 1)) {
                        var iterator = children.iterator();
                        while (iterator.hasNext()) {
                            Path path = iterator.next();
                            if (path.getNameCount() - from.getNameCount() > MAX_DEPTH || directories.size() + copies.size() >= MAX_FILES)
                                throw new IOException("Folder traversal limit");
                            if (Files.isDirectory(path, NOFOLLOW_LINKS)) {
                                if (otherRootKey(path, book.getLibraryPath().getId(), roots))
                                    throw new IOException("Another library claims an audiobook folder");
                                directories.add(path);
                            }
                            else addCopy(copies, path, parent, targetDirectory);
                        }
                    }
                } else {
                    addCopy(copies, from, parent, targetDirectory);
                }
                Path destination = targetDirectory.resolve(parent.relativize(from));
                String rel = target.root().relativize(destination.getParent()).toString();
                if (rel.length() > 512 || sources.size() > MAX_FILES) throw new IOException("Catalog path too long");
                layout.add(new CatalogFile(file.getId(), file.getFileName(), file.getFileSubPath(), rel, file.isFolderBased()));
            }
            for (Path path : sources.values()) {
                String base = path.getFileName().toString().replaceFirst("\\.[^.]+$", "");
                for (String suffix : List.of(".metadata.json", ".metadata.opf", ".cover.jpg", ".cover.png")) {
                    Path sidecar = path.resolveSibling(base + suffix);
                    if (Files.exists(sidecar, NOFOLLOW_LINKS) && !copies.containsKey(sidecar)) {
                        boolean keep = sharedSidecar(book, root.relativize(path.getParent()).toString(), base);
                        copies.put(sidecar, new Transfer(sidecar, targetDirectory.resolve(parent.relativize(sidecar)), state(sidecar), keep));
                    }
                }
            }
            if (copies.isEmpty() || copies.size() > MAX_FILES) throw new IOException("File count limit");
            Item item = new Item(id, display, "ready", copies.size(), folderName, null);
            return new BookMove(item, book.getLibrary().getId(), book.getLibraryPath().getId(), root, targetDirectory,
                    List.copyOf(layout), List.copyOf(copies.values()),
                    directories.stream().map(path -> parent.relativize(path)).toList());
        } catch (IOException | InvalidPathException error) {
            return blocked(id, display, "unavailable", "A source path is unsupported or cannot be read.", folderName, files.size());
        }
    }

    private BookMove blocked(long id, String title, String status, String reason, String destination, int count) {
        return new BookMove(new Item(id, title, status, count, destination, reason), 0, 0, null, null, List.of(), List.of(), List.of());
    }

    private List<ManagedRoot> managedRoots() {
        return entityManager.createQuery("SELECT lp FROM LibraryPathEntity lp", LibraryPathEntity.class)
                .getResultList().stream().map(folder -> {
                    Path configured = Path.of(folder.getPath()).toAbsolutePath().normalize();
                    try {
                        Path real = configured.toRealPath();
                        return new ManagedRoot(folder.getId(), real, key(real));
                    } catch (IOException error) {
                        return new ManagedRoot(folder.getId(), configured, null);
                    }
                }).toList();
    }

    private static Object key(Path path) throws IOException {
        return Files.readAttributes(path, BasicFileAttributes.class, NOFOLLOW_LINKS).fileKey();
    }

    private static boolean overlapping(Path path, long id, List<ManagedRoot> roots) throws IOException {
        Object fileKey = key(path);
        return roots.stream().anyMatch(root -> root.id() != id &&
                (path.startsWith(root.path()) || root.path().startsWith(path) || (fileKey != null && fileKey.equals(root.key()))));
    }

    private static boolean otherRootKey(Path path, long id, List<ManagedRoot> roots) throws IOException {
        Object fileKey = key(path);
        return fileKey != null && roots.stream().anyMatch(root -> root.id() != id && fileKey.equals(root.key()));
    }

    private static boolean insideOtherRoot(Path root, Path source, long id, List<ManagedRoot> roots) throws IOException {
        for (Path dir = source.getParent(); !dir.equals(root); dir = dir.getParent())
            if (otherRootKey(dir, id, roots)) return true;
        return false;
    }

    private boolean sharedSource(BookEntity book, Path root, Path path, boolean folder) {
        String parent = root.relativize(path.getParent()).toString();
        String name = path.getFileName().toString();
        Long owner = book.getId();
        String libraryRoot = book.getLibraryPath().getPath();
        String at = """
                SELECT COUNT(f) FROM BookFileEntity f WHERE f.book.libraryPath.path = :root AND f.book.id <> :owner
                AND f.fileSubPath = :parent AND f.fileName = :name
                """;
        if (entityManager.createQuery(at, Long.class).setParameter("root", libraryRoot).setParameter("owner", owner)
                .setParameter("parent", parent).setParameter("name", name).getSingleResult() > 0) return true;
        if (folder) {
            String subtree = root.relativize(path).toString();
            if (entityManager.createQuery("""
                    SELECT COUNT(f) FROM BookFileEntity f WHERE f.book.libraryPath.path = :root AND f.book.id <> :owner
                    AND (f.fileSubPath = :subtree OR f.fileSubPath LIKE :descendant ESCAPE '!')
                    """, Long.class).setParameter("root", libraryRoot).setParameter("owner", owner)
                    .setParameter("subtree", subtree).setParameter("descendant", escapeLike(subtree) + java.io.File.separator + "%")
                    .getSingleResult() > 0) return true;
        }
        for (Path ancestor = path.getParent(); !ancestor.equals(root); ancestor = ancestor.getParent()) {
            if (entityManager.createQuery(at + " AND f.folderBased = true", Long.class)
                    .setParameter("root", libraryRoot).setParameter("owner", owner)
                    .setParameter("parent", root.relativize(ancestor.getParent()).toString())
                    .setParameter("name", ancestor.getFileName().toString()).getSingleResult() > 0) return true;
        }
        return false;
    }

    private boolean sharedSidecar(BookEntity book, String parent, String base) {
        return entityManager.createQuery("""
                SELECT COUNT(f) FROM BookFileEntity f WHERE f.book.libraryPath.path = :root AND f.book.id <> :owner
                AND f.fileSubPath = :parent AND f.fileName LIKE :stem ESCAPE '!'
                """, Long.class).setParameter("root", book.getLibraryPath().getPath()).setParameter("owner", book.getId())
                .setParameter("parent", parent).setParameter("stem", escapeLike(base) + ".%").getSingleResult() > 0;
    }

    private static String escapeLike(String value) {
        return value.replace("!", "!!").replace("%", "!%").replace("_", "!_");
    }

    private boolean catalogStillAtSource(BookMove move) {
        try {
            return Boolean.TRUE.equals(transaction.execute(status -> {
                BookEntity book = entityManager.find(BookEntity.class, move.item().id());
                return book != null && book.getLibraryPath() != null && book.getLibraryPath().getId() == move.folder();
            }));
        } catch (RuntimeException error) {
            log.warn("Could not confirm the catalog location for book {}", move.item().id());
            return false;
        }
    }

    private static Path within(Path root, String directory, String name) throws IOException {
        Path relative = Path.of(directory, name);
        Path path = root.resolve(relative).normalize();
        if (relative.isAbsolute() || !path.startsWith(root) || path.equals(root) || !path.getFileName().toString().equals(name))
            throw new IOException("Invalid source path");
        return path;
    }

    private static void rejectSymbolicLinks(Path root, Path path) throws IOException {
        Path current = root;
        for (Path component : root.relativize(path)) {
            current = current.resolve(component);
            if (Files.isSymbolicLink(current)) throw new IOException("Symbolic link");
        }
    }

    private static Path commonParent(Path root, Collection<Path> paths) {
        Path parent = paths.iterator().next().getParent();
        for (Path path : paths) {
            while (!path.getParent().startsWith(parent) && !parent.equals(root)) parent = parent.getParent();
        }
        return parent;
    }

    private static FileState state(Path path) throws IOException {
        var attrs = Files.readAttributes(path, BasicFileAttributes.class, NOFOLLOW_LINKS);
        if (!attrs.isRegularFile()) throw new IOException("Not a regular file");
        return new FileState(attrs.size(), attrs.lastModifiedTime().toMillis(), attrs.fileKey());
    }

    private static void addCopy(Map<Path, Transfer> copies, Path from, Path parent, Path destination) throws IOException {
        if (copies.size() >= MAX_FILES) throw new IOException("File count limit");
        copies.putIfAbsent(from, new Transfer(from, destination.resolve(parent.relativize(from)), state(from), false));
    }

    private Item relocate(BookMove move, Destination target) {
        boolean catalogUpdated = false;
        boolean commitAttempted = false;
        var created = new LinkedHashMap<Path, Object>();
        var newDirectories = new ArrayList<Path>();
        try {
            if (!target.equals(transaction.execute(status -> destination(target.library(), target.folder()))))
                return move.item().withStatus("conflict", "The destination folder changed.");
            for (var file : move.copies()) {
                rejectSymbolicLinks(move.sourceRoot(), file.from());
                if (!state(file.from()).equals(file.expected()))
                    return move.item().withStatus("conflict", "A source file changed after the review.");
            }
            Files.createDirectory(move.target());
            created.put(move.target(), key(move.target()));
            newDirectories.add(move.target());
            for (Path path : move.directories()) ensureParents(move.target(), move.target().resolve(path), created, newDirectories);
            for (Transfer copy : move.copies()) {
                ensureParents(move.target(), copy.to().getParent(), created, newDirectories);
                try (var input = Files.newInputStream(copy.from(), NOFOLLOW_LINKS);
                     var output = openDestination(copy)) {
                    created.put(copy.to(), key(copy.to()));
                    input.transferTo(Channels.newOutputStream(output));
                    Files.setLastModifiedTime(copy.to(), FileTime.fromMillis(copy.expected().modified()));
                    output.force(true);
                }
                if (Files.mismatch(copy.from(), copy.to()) != -1 || !state(copy.from()).equals(copy.expected()))
                    throw new IOException("File changed while copying");
            }
            for (Transfer copy : move.copies()) {
                if (!state(copy.from()).equals(copy.expected()) || !Objects.equals(created.get(copy.to()), key(copy.to())))
                    throw new IOException("A file changed before the catalog update");
            }
            boolean durable = syncDirectories(target.root(), newDirectories);
            commitAttempted = true;
            transaction.executeWithoutResult(status -> updateCatalog(move, target));
            catalogUpdated = true;
            if (!durable) return move.item().withStatus("moved-with-source",
                    "Verified copies are in the destination. The filesystem could not confirm directory writes, so the originals were kept.");
            boolean retained = false;
            for (Transfer copy : move.copies()) {
                if (copy.keepSource()) continue;
                try {
                    rejectSymbolicLinks(move.sourceRoot(), copy.from());
                    rejectSymbolicLinks(target.root(), copy.to());
                    if (state(copy.from()).equals(copy.expected()) && Objects.equals(created.get(copy.to()), key(copy.to())) &&
                            Files.mismatch(copy.from(), copy.to()) == -1) Files.delete(copy.from());
                    else retained = true;
                } catch (IOException error) {
                    retained = true;
                }
            }
            return retained
                    ? move.item().withStatus("moved-with-source", "The catalog points to verified copies. A source file still needs review.")
                    : move.item().withStatus("moved", null);
        } catch (FileAlreadyExistsException error) {
            return move.item().withStatus("conflict", "A file or folder already occupies the destination.");
        } catch (RuntimeException | IOException error) {
            log.warn("Guarded relocation failed for book {}: {}", move.item().id(), error.getClass().getSimpleName());
            return move.item().withStatus("failed", "The move could not be completed. Review the book before trying again.");
        } finally {
            if (!catalogUpdated && (!commitAttempted || catalogStillAtSource(move))) {
                created.reversed().forEach(GuardedBookRelocation::removeCreated);
            }
        }
    }

    private void updateCatalog(BookMove move, Destination target) {
        BookEntity book = entityManager.find(BookEntity.class, move.item().id(), LockModeType.PESSIMISTIC_WRITE);
        LibraryPathEntity folder = entityManager.find(LibraryPathEntity.class, target.folder());
        require(book != null && book.getLibraryPath() != null && book.getLibraryPath().getId() == move.folder() &&
                folder != null && folder.getLibrary().getId() == target.library() &&
                target.equals(destination(target.library(), target.folder())), CONFLICT, "The catalog changed during the move.");
        List<ManagedRoot> roots = managedRoots();
        try {
            require(Path.of(book.getLibraryPath().getPath()).toRealPath().equals(move.sourceRoot()) &&
                    !overlapping(move.sourceRoot(), move.folder(), roots) && !overlapping(target.root(), target.folder(), roots),
                    CONFLICT, "The source root changed during the move.");
        } catch (IOException error) {
            throw new ResponseStatusException(CONFLICT, "The source root changed during the move.");
        }
        var current = book.getBookFiles();
        require(current.size() == move.files().size(), CONFLICT, "The book files changed during the move.");
        for (CatalogFile file : move.files()) {
            BookFileEntity entry = current.stream().filter(row -> row.getId() == file.id()).findFirst()
                    .orElseThrow(() -> new ResponseStatusException(CONFLICT));
            require(entry.getFileName().equals(file.name()) && entry.getFileSubPath().equals(file.originalSubpath()) &&
                    entry.isFolderBased() == file.folder(), CONFLICT, "The book files changed during the move.");
            try {
                Path old = within(move.sourceRoot(), file.originalSubpath(), file.name());
                require(!insideOtherRoot(move.sourceRoot(), old, move.folder(), roots) &&
                        !sharedSource(book, move.sourceRoot(), old, file.folder()), CONFLICT, "A source file gained another owner.");
            } catch (IOException error) {
                throw new ResponseStatusException(CONFLICT, "The source file changed during the move.");
            }
            entry.setFileSubPath(file.newSubpath());
        }
        book.setLibraryPath(folder);
        book.setLibrary(folder.getLibrary());
    }

    private static FileChannel openDestination(Transfer copy) throws IOException {
        Set<OpenOption> options = Set.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE, NOFOLLOW_LINKS);
        var source = Files.getFileAttributeView(copy.from(), PosixFileAttributeView.class, NOFOLLOW_LINKS);
        if (source == null || !Files.getFileStore(copy.to().getParent()).supportsFileAttributeView(PosixFileAttributeView.class))
            return FileChannel.open(copy.to(), options);
        var permissions = PosixFilePermissions.asFileAttribute(source.readAttributes().permissions());
        return FileChannel.open(copy.to(), options, permissions);
    }

    private static void ensureParents(Path root, Path path, Map<Path, Object> created, List<Path> directories) throws IOException {
        if (root.equals(path)) return;
        Path current = root;
        for (Path component : root.relativize(path)) {
            current = current.resolve(component);
            if (created.containsKey(current)) {
                if (created.get(current) == null || !created.get(current).equals(key(current)))
                    throw new IOException("The reserved directory changed");
                continue;
            }
            Files.createDirectory(current);
            created.put(current, key(current));
            directories.add(current);
        }
    }

    private static boolean syncDirectories(Path root, List<Path> created) {
        try {
            for (Path directory : created.reversed()) syncDirectory(directory);
            syncDirectory(root);
            return true;
        } catch (IOException | UnsupportedOperationException error) {
            return false;
        }
    }

    private static void syncDirectory(Path directory) throws IOException {
        try (var channel = FileChannel.open(directory, StandardOpenOption.READ, NOFOLLOW_LINKS)) {
            channel.force(true);
        }
    }

    private static void removeCreated(Path path, Object expectedKey) {
        try {
            if (expectedKey != null && expectedKey.equals(key(path))) Files.delete(path);
        } catch (NoSuchFileException ignored) {
        } catch (IOException error) {
            log.warn("A guarded relocation staging path needs review");
        }
    }

    private static void require(boolean value, org.springframework.http.HttpStatus status, String reason) {
        if (!value) throw new ResponseStatusException(status, reason);
    }

    private static String digest(String value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}

