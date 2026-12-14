import base64
import hashlib
import json
import os
import re
import resource
import shutil
import sys

from mutagen import File, id3
from mutagen.oggflac import OggFLAC
from mutagen.flac import FLAC, Picture
from mutagen.mp3 import MP3
from mutagen.mp4 import MP4, MP4Cover, MP4FreeForm
from mutagen.oggopus import OggOpus
from mutagen.oggvorbis import OggVorbis
from mutagen.wave import WAVE

readers = {"mp3": MP3, "wav": WAVE, "m4b": MP4, "m4a": MP4, "flac": FLAC, "opus": OggOpus, "ogg": lambda file: File(file, options=[OggVorbis, OggOpus, OggFLAC])}
# Catalog field, ID3 frame, MP4 atom and Vorbis comment.
fields = {
    "title": ("TIT2", "©nam", "title"),
    "album": ("TALB", "©alb", "album"),
    "authors": ("TPE1", "©ART", "artist"),
    "albumArtist": ("TPE2", "aART", "albumartist"),
    "narrator": ("TCOM", "©wrt", "composer"),
    "categories": ("TCON", "©gen", "genre"),
    "publishedDate": ("TDRC", "©day", "date"),
    "publisher": ("TPUB", None, "publisher"),
    "language": ("TLAN", None, "language"),
    "description": ("COMM", "desc", "description"),
    "seriesName": (None, None, "series"),
    "seriesNumber": (None, None, "series_part"),
    "audibleId": (None, None, "asin"),
    "isbn13": (None, None, "isbn"),
    "tags": (None, None, "tags"),
}


def text(value):
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return str(value)


def tag(audio, key, value=None):
    frame, atom, name = fields[key]
    tags = audio.tags
    if isinstance(audio, (MP3, WAVE)):
        code = frame or "TXXX:" + name
        if frame == "COMM":
            code = "COMM::eng"
        if value is None:
            return tags[code].text if tags and code in tags else []
        if not frame:
            entry = id3.TXXX(encoding=3, desc=name, text=[value])
        elif frame == "COMM":
            entry = id3.COMM(encoding=3, lang="eng", desc="", text=[value])
        else:
            entry = id3.Frames[frame](encoding=3, text=[value])
        tags.add(entry)
    elif isinstance(audio, MP4):
        code = atom or "----:com.apple.iTunes:" + name
        if value is None:
            return tags.get(code, []) if tags else []
        tags[code] = [value if atom else MP4FreeForm(value.encode("utf-8"))]
    elif value is None:
        return tags.get(name, []) if tags else []
    else:
        tags[name] = [value]


def artwork(audio, jpeg=None):
    tags = audio.tags
    if isinstance(audio, MP4):
        images = tags.get("covr", []) if tags else []
        if jpeg:
            tags["covr"] = [MP4Cover(jpeg, imageformat=MP4Cover.FORMAT_JPEG), *images[1:]]
        return bytes(images[0]) if images else None
    if isinstance(audio, (MP3, WAVE)):
        pictures = tags.getall("APIC") if tags else []
    elif isinstance(audio, FLAC):
        pictures = audio.pictures
    else:
        pictures = [Picture(base64.b64decode(data)) for data in (tags or {}).get("metadata_block_picture", [])]
    front = next((p for p in pictures if p.type == 3), None)
    if front is None and pictures:
        front = next((p for p in pictures if p.type == 0), None)
    if not jpeg:
        return front.data if front else None
    others = [p for p in pictures if p is not front]
    if isinstance(audio, (MP3, WAVE)):
        if front:
            del tags[front.HashKey]
        desc = ""
        while "APIC:" + desc in tags:
            desc += "Cover"
        tags.add(id3.APIC(encoding=3, mime="image/jpeg", type=3, desc=desc, data=jpeg))
    else:
        picture = Picture()
        picture.type = 3
        picture.mime = "image/jpeg"
        picture.data = jpeg
        if isinstance(audio, FLAC):
            audio.clear_pictures()
            for image in [picture, *others]:
                audio.add_picture(image)
        else:
            tags["metadata_block_picture"] = [base64.b64encode(p.write()).decode("ascii") for p in [picture, *others]]


def values(audio, keys):
    result = {}
    for key in keys:
        if key == "cover":
            data = artwork(audio)
            result[key] = hashlib.sha256(data).hexdigest() if data else None
        else:
            result[key] = "; ".join(map(text, tag(audio, key))) or None
    return result


def chapter_tags(audio, chapters, duration):
    tags = audio.tags
    if isinstance(audio, (MP3, WAVE)):
        tags.delall("CHAP")
        tags.delall("CTOC")
        ids = []
        for index, chapter in enumerate(chapters):
            name = "ch" + str(index)
            ids.append(name)
            end = chapters[index + 1]["startMs"] if index + 1 < len(chapters) else duration
            title = id3.TIT2(encoding=3, text=[chapter["title"]])
            tags.add(id3.CHAP(element_id=name, start_time=chapter["startMs"], end_time=end, sub_frames=[title]))
        # Each ID3 table of contents has a one-byte child count.
        if len(ids) > 255:
            groups = []
            for start in range(0, len(ids), 255):
                name = "group" + str(start)
                tags.add(id3.CTOC(element_id=name, flags=1, child_element_ids=ids[start:start + 255]))
                groups.append(name)
            ids = groups
        tags.add(id3.CTOC(element_id="toc", flags=3, child_element_ids=ids))
    else:
        for key in list(tags.keys()):
            if re.fullmatch(r"chapter\d+(?:name|url)?", key, re.I):
                del tags[key]
        for index, chapter in enumerate(chapters, 1):
            seconds, ms = divmod(chapter["startMs"], 1000)
            minutes, seconds = divmod(seconds, 60)
            hours, minutes = divmod(minutes, 60)
            key = f"CHAPTER{index:03}"
            tags[key] = [f"{hours:02}:{minutes:02}:{seconds:02}.{ms:03}"]
            tags[key + "NAME"] = [chapter["title"]]


def process(track, edits, keys, jpeg, preview):
    reader = readers[track["extension"]]
    with os.fdopen(os.open(track["path"], os.O_RDONLY | os.O_NOFOLLOW), "rb") as source:
        audio = reader(source)
        before = values(audio, keys)
        if preview and before.get("cover") and before["cover"] != preview:
            image = artwork(audio)
            if len(image) <= 4 * 1024**2:
                before["picture"] = base64.b64encode(image).decode("ascii")
        changed = {key: value for key, value in edits.items() if before[key] != value}
        chapters = track.get("chapters")
        if not changed and not chapters:
            return before
        remuxed = chapters and isinstance(audio, MP4)
        original = audio.tags
        with open("edition-" + str(track["index"]), "r+b" if remuxed else "x+b") as target:
            if not remuxed:
                source.seek(0)
                shutil.copyfileobj(source, target, 1024 * 1024)
                target.seek(0)
            audio = reader(target)
            if audio.tags is None:
                audio.add_tags()
            if remuxed:
                audio.tags.clear()
                audio.tags.update(original or {})
            elif chapters:
                chapter_tags(audio, chapters, track["durationMs"])
            for key, value in changed.items():
                if key == "cover":
                    artwork(audio, jpeg)
                else:
                    tag(audio, key, value)
            target.seek(0)
            audio.save(target)
            target.seek(0)
            saved = reader(target)
            if remuxed and saved.tags != audio.tags:
                raise ValueError("MP4 tags were not preserved")
            if values(saved, keys) != {**before, **changed}:
                raise ValueError("Metadata verification failed")
    return before


def main():
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
    os.umask(0o077)
    data = json.load(sys.stdin)
    jpeg = base64.b64decode(data["jpeg"]) if data.get("jpeg") else None
    results = []
    preview = data.get("preview")
    for track in data["tracks"]:
        tags = process(track, data["edits"], data["keys"], jpeg, preview)
        if tags.get("cover") != preview:
            preview = None
        results.append(tags)
    json.dump(results, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
