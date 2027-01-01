### Security

- A file uploaded straight to S3-compatible storage is now moved out of reach of its upload link before OpenPost checks it, so the file you review is the file that gets published. When OpenPost sends a file to a network itself, it also stops if the stored file no longer matches what was checked. Networks that download media from a link do not get this second check.
