# Enve Library changes to Grimmory

This backend includes a modified copy of Grimmory 3.6.0 from [revision `9b7772ce139f526640edd8cfd61bc5fe3b2c45f9`](https://github.com/grimmory-tools/grimmory/tree/9b7772ce139f526640edd8cfd61bc5fe3b2c45f9). The [license](LICENSE) and [upstream notice](NOTICE) accompany it.

On December 11, 2026, Enve changed the book-detail response to restore the latest reading and listening progress for each file format, including rewinds. The associated tests cover independent positions and tie-breaking for file updates.

Enve also changed the API documentation, update checker, email, metadata requests and OPDS labels to identify Enve Library. The OpenAPI and OPDS tests reflect those changes. Enve added a separate guarded file relocation endpoint on December 13, 2026. It previews and verifies grouped file moves before changing their catalog locations, preserving the book and file IDs. Enve added a copy-on-write endpoint for identical local book files and shared the filesystem operations’ monitoring lock with relocation. These additions preserve the catalog identities and each reader’s data. The remaining backend files match the pinned Grimmory revision.
