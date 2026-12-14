#include <stdio.h>
#include <stdlib.h>
#include "mobi.h"

__attribute__((import_module("enve"), import_name("entry")))
void entry(const char *name, size_t length, const unsigned char *bytes, size_t size);

static void emit(const MOBIPart *part, const char *prefix) {
    for (; part; part = part->next) {
        if (!part->size) continue;
        char name[64];
        MOBIFileMeta meta = mobi_get_filemeta_by_type(part->type);
        int length = part->type == T_OPF
            ? snprintf(name, sizeof name, "content.opf")
            : snprintf(name, sizeof name, "%s%05zu.%s", prefix, part->uid, meta.extension);
        if (length <= 0 || length >= (int) sizeof name) __builtin_trap();
        entry(name, length, part->data, part->size);
    }
}

// One fresh instance per book. No files, environment, or credentials enter the module.
int convert(void *bytes, size_t size) {
    FILE *input = fmemopen(bytes, size, "rb");
    MOBIData *book = mobi_init();
    if (!input || !book) return 1;
    MOBI_RET status = mobi_load_file(book, input);
    fclose(input);
    if (status == MOBI_FILE_ENCRYPTED) return 2;
    if (status != MOBI_SUCCESS) return 1;
    if (mobi_is_encrypted(book)) return 2;
    if (mobi_is_replica(book)) return 3;
    MOBIRawml *publication = mobi_init_rawml(book);
    if (!publication || mobi_parse_rawml(publication, book) != MOBI_SUCCESS || !publication->markup) return 1;
    emit(publication->markup, "part");
    if (publication->flow) emit(publication->flow->next, "flow");
    emit(publication->resources, "resource");
    return mobi_is_rawml_kf8(publication) ? 0 : 4;
}
