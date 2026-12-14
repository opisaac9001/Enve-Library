#ifndef __APPLE__
#define _POSIX_C_SOURCE 200809L
#endif
#include <archive.h>
#include <archive_entry.h>
#include <inttypes.h>
#include <locale.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

#ifdef __APPLE__
#include <mach/mach.h>
#include <pthread.h>

// Darwin rejects RLIMIT_AS. Stop the worker if its resident memory crosses the limit.
static void *monitor(void *arg) {
    (void)arg;
    for (;;) {
        mach_task_basic_info_data_t info;
        mach_msg_type_number_t count = MACH_TASK_BASIC_INFO_COUNT;
        if (task_info(mach_task_self(), MACH_TASK_BASIC_INFO, (task_info_t)&info, &count) != KERN_SUCCESS ||
            info.resident_size > 384UL * 1024 * 1024) _exit(1);
        usleep(25000);
    }
}
#endif

static int limit(int resource, rlim_t maximum) {
    struct rlimit current;
    if (getrlimit(resource, &current) != 0) return -1;
    if (current.rlim_cur <= maximum) return 0;
    current.rlim_cur = maximum;
    return setrlimit(resource, &current);
}

static int page(struct archive *reader, int64_t remaining) {
    char buffer[64 * 1024];
    if (remaining <= 0 || remaining > 32 * 1024 * 1024) return 1;
    for (;;) {
        la_ssize_t length = archive_read_data(reader, buffer, sizeof(buffer));
        if (length < 0 || length > remaining) return 1;
        if (length == 0) return remaining != 0;
        if (fwrite(buffer, 1, length, stdout) != (size_t)length) return 1;
        remaining -= length;
    }
}

// Stored RAR4 entries can pass archive_read_data without a CRC check.
static int64_t rar_checksum(struct archive *reader) {
    off_t start = archive_read_header_position(reader);
    off_t end = archive_filter_bytes(reader, 0);
    if (start == 0) start = 7;
    if (start < 0 || start >= end || end - start > 4 * 1024 * 1024) return -1;
    unsigned char header[20];
    for (int i = 0; i < 64 && end - start >= 20; ++i) {
        if (pread(STDIN_FILENO, header, sizeof(header), start) != sizeof(header)) return -1;
        int length = header[5] | (header[6] << 8);
        if (length < 7 || length > end - start) return -1;
        if (header[2] == 0x74) {
            if (length < 32 || length != end - start || (header[3] & 7)) return -1;
            return header[16] | (header[17] << 8) | (header[18] << 16) | ((int64_t)header[19] << 24);
        }
        start += length;
        if (header[4] & 0x80) {
            int64_t extra = header[7] | (header[8] << 8) | (header[9] << 16) | ((int64_t)header[10] << 24);
            if (extra > end - start) return -1;
            start += extra;
        }
    }
    return -1;
}

static int read_comic(struct archive *reader, const char *targets) {
    unsigned char selected[22001] = {0};
    int pending = 0;
    if (strcmp(targets, "0")) {
        for (;;) {
            char *end;
            long index = strtol(targets, &end, 10);
            if (index < 1 || index > 22000 || selected[index]) return 1;
            selected[index] = 1;
            pending++;
            if (!*end) break;
            if (*end != ',') return 1;
            targets = end + 1;
        }
    }
    if (lseek(STDIN_FILENO, 0, SEEK_SET) != 0 ||
        archive_read_open_fd(reader, STDIN_FILENO, 65536) != ARCHIVE_OK) return 1;
    size_t directory = 0;
    int64_t remaining = 8LL * 1024 * 1024 * 1024;
    int index = 0;
    struct archive_entry *entry;
    int status;
    while ((status = archive_read_next_header(reader, &entry)) == ARCHIVE_OK) {
        if (++index > 22000 || archive_entry_is_encrypted(entry) ||
            archive_entry_symlink(entry) || archive_entry_hardlink(entry)) return 1;
        const char *name = archive_entry_pathname_utf8(entry);
        if (!name || !*name || (directory += strlen(name) + 46) > 4 * 1024 * 1024) return 1;
        int folder = archive_entry_filetype(entry) == AE_IFDIR;
        if (!folder && (archive_entry_filetype(entry) != AE_IFREG ||
                        !archive_entry_size_is_set(entry))) return 1;
        int64_t size = folder ? 0 : archive_entry_size(entry);
        if (size < 0 || size > remaining) return 1;
        remaining -= size;
        if (selected[index]) {
            if (page(reader, size)) return 1;
            if (--pending == 0) return 0;
            continue;
        }
        if (!pending) {
            int64_t crc = -1;
            if (!folder && archive_format(reader) == ARCHIVE_FORMAT_RAR) {
                crc = rar_checksum(reader);
                if (crc < 0) return 1;
            }
            const char *suffix = folder && name[strlen(name) - 1] != '/' ? "/" : "";
            if (printf("%" PRId64 "\t%" PRId64 "\t%s%s%c", size, crc, name, suffix, 0) < 0) return 1;
        }
        if (archive_read_data_skip(reader) != ARCHIVE_OK) return 1;
    }
    return pending || !index || status != ARCHIVE_EOF || archive_read_has_encrypted_entries(reader) > 0;
}

int main(int argc, char **argv) {
    if (limit(RLIMIT_CPU, 15) || limit(RLIMIT_CORE, 0)) return 1;
#ifdef __APPLE__
    pthread_t watcher;
    if (pthread_create(&watcher, NULL, monitor, NULL)) return 1;
#else
    if (limit(RLIMIT_AS, 384UL * 1024 * 1024)) return 1;
#endif
    if (!setlocale(LC_CTYPE, "")) return 1;
    if (argc == 2 && strcmp(argv[1], "--probe") == 0) {
        struct archive *probe = archive_read_new();
        if (!probe) return 1;
        int available = archive_read_support_format_rar(probe) == ARCHIVE_OK &&
                        archive_read_support_format_rar5(probe) == ARCHIVE_OK &&
                        archive_read_support_format_7zip(probe) == ARCHIVE_OK;
        return archive_read_free(probe) != ARCHIVE_OK || !available;
    }
    if (argc != 3) return 1;
    struct archive *reader = archive_read_new();
    if (!reader) return 1;
    int supported = 0;
    if (!strcmp(argv[1], "cbr")) {
        supported = archive_read_support_format_rar(reader) == ARCHIVE_OK &&
                    archive_read_support_format_rar5(reader) == ARCHIVE_OK;
    } else if (!strcmp(argv[1], "cb7")) {
        supported = archive_read_support_format_7zip(reader) == ARCHIVE_OK;
    }
    int failed = !supported || read_comic(reader, argv[2]);
    return archive_read_free(reader) != ARCHIVE_OK || failed || fflush(stdout) != 0;
}
