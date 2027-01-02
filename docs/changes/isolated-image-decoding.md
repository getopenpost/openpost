### Security

- Pictures are opened in separate, short-lived processes with their own limits, so a damaged or huge picture can no longer stop the server or hold up other people.
- Several large photos at once can no longer use more memory than the server has. A small server refuses a picture it cannot open, such as a very large AVIF, and says to make it smaller or save it as a JPEG.
