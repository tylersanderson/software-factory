export function writeFully(stream, text) {
    if (!text)
        return Promise.resolve();
    return new Promise((resolve, reject) => {
        stream.write(text, (error) => {
            if (error)
                reject(error);
            else
                resolve();
        });
    });
}
