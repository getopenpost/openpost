### Security

- OpenPost now decodes uploaded and fetched images once inside short-lived, memory- and CPU-bounded worker processes with per-caller and pool-wide limits, keeping large or malformed images from exhausting the web server or blocking other users while keeping temporary capacity errors retryable.
- Picture workers now follow the memory the server really has, including a container limit, so several large photos at once can no longer get the server stopped. A small server refuses a picture it cannot open, such as a very large AVIF, and says to make it smaller or save it as a JPEG.
