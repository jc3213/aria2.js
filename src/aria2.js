class Aria2 {
    #url;
    #xml;
    #wsa;
    #secret;
    #socket;
    #id = 0;
    #tries = 0;
    #retries = 10;
    #timeout = 10000;
    #tick;
    #pending = new Map();
    #onopen = null;
    #onmessage = null;
    #onclose = null;
    #call;

    constructor(url, secret) {
        if (url === undefined) {
            this.url = 'http://localhost:6800/jsonrpc';
            this.secret = '';
        } else {
            let i = url.indexOf('#');

            if (i !== -1) {
                this.url = url.substring(0, i);
                this.secret = url.substring(i + 1);
            } else {
                this.url = url;
                this.secret = secret || '';
            }
        }

        this.#call = this.#post;
    }

    set url(string) {
        if (string.startsWith('http://') || string.startsWith('https://')) {
            this.#url = this.#xml = string;
            this.#wsa = 'ws' + string.substring(4);
        } else if (string.startsWith('ws://') || string.startsWith('wss://')) {
            this.#xml = 'http' + string.substring(2);
            this.#url = this.#wsa = string;
        } else {
            throw new TypeError('Invalid URL: expected a valid http(s):// or ws(s):// URL');
        }
    }
    get url() {
        return this.#url;
    }

    set secret(string) {
        this.#secret = 'token:' + string;
    }
    get secret() {
        return this.#secret.substring(6);
    }

    set retries(number) {
        let n = number | 0;

        if (n < 0) {
            this.#retries = Infinity;
        } else {
            this.#retries = n;
        }
    }
    get retries() {
        return this.#retries;
    }

    set timeout(number) {
        let n = number | 0;

        if (n > 1) {
            this.#timeout = n * 1000;
        } else {
            this.#timeout = 1000;
        }
    }
    get timeout() {
        return this.#timeout / 1000;
    }

    get ready() {
        let socket = this.#socket;

        if (socket === null) {
            return false;
        }

        return socket.readyState === WebSocket.OPEN;
    }

    set onopen(callback) {
        if (typeof callback === 'function') {
            this.#onopen = callback;
        } else {
            this.#onopen = null;
        }
    }
    get onopen() {
        return this.#onopen;
    }

    set onmessage(callback) {
        if (typeof callback === 'function') {
            this.#onmessage = callback;
        } else {
            this.#onmessage = null;
        }
    }
    get onmessage() {
        return this.#onmessage;
    }

    set onclose(callback) {
        if (typeof callback === 'function') {
            this.#onclose = callback;
        } else {
            this.#onclose = null;
        }
    }
    get onclose() {
        return this.#onclose;
    }

    #abort() {
        let pending = this.#pending;

        if (pending.size === 0) {
            return;
        }

        for (let session of pending.values()) {
            session.reject(new Error('WebSocket error: connection closed'));
        }

        pending.clear();
    }

    #open() {
        let url = this.#url;
        let socket = this.#socket;

        if (socket) {
            if (socket.url === url) {
                let state = socket.readyState;

                if (state === WebSocket.OPEN) {
                    let onopen = this.#onopen;

                    if (onopen) {
                        onopen();
                    }

                    return;
                }

                if (state === WebSocket.CONNECTING) {
                    throw new Error('WebSocket error: still in CONNECTING state');
                }

                socket.onopen = null;
                socket.onmessage = null;
                socket.onclose = null;
                socket.onerror = null;
            } else {
                this.#close();
            }
        }

        socket = new WebSocket(url);
        this.#socket = socket;

        socket.onopen = (event) => {
            this.#tries = 0;

            let onopen = this.#onopen;

            if (onopen) {
                onopen(event);
            }
        };

        socket.onmessage = (event) => {
            let json = JSON.parse(event.data);
            let id = json.id;

            if (id !== undefined) {
                let pending = this.#pending;
                let session = pending.get(id);

                if (session) {
                    pending.delete(id);
                    session.resolve(json);
                }
            } else {
                let onmessage = this.#onmessage;

                if (onmessage) {
                    onmessage(json);
                }
            }
        };

        socket.onclose = (event) => {
            this.#abort();

            let onclose = this.#onclose;

            if (onclose) {
                onclose(event);
            }

            if (this.#tries++ < this.#retries) {
                this.#tick = setTimeout(() => this.#open(), this.#timeout);
            } else {
                this.#tries = 0;
            }
        };
    }

    #close() {
        let socket = this.#socket;

        if (socket === null) {
            return;
        }

        let state = socket.readyState;

        if (state === WebSocket.OPEN || state === WebSocket.CONNECTING) {
            socket.onopen = null;
            socket.onmessage = null;
            socket.onclose = null;
            socket.onerror = null;
            socket.close();
            this.#abort();
        }
    }

    #send(json) {
        return new Promise((resolve, reject) => {
            let socket = this.#socket;

            if (socket.readyState !== WebSocket.OPEN) {
                throw new Error('WebSocket error: failed to send message');
            }

            this.#pending.set(json.id, { resolve, reject });
            socket.send(JSON.stringify(json));
        });
    }

    #post(json) {
        return fetch(this.#xml, { method: 'POST', body: JSON.stringify(json) }).then((response) => {
            if (response.ok) {
                return response.json();
            }

            throw new Error('Network error: ' + response.status + ' ' + response.statusText);
        });
    }

    call(method, params) {
        if (params) {
            params = [this.#secret].concat(params);
        } else {
            params = [this.#secret];
        }

        return this.#call({ jsonrpc: '2.0', id: this.#id++, method, params });
    }

    multicall(args) {
        let calls = [];
        let secret = this.#secret;

        for (let i = 0, l = args.length; i < l; i++) {
            let arg = args[i];
            let params = arg.params;

            if (params) {
                params = [secret].concat(params);
            } else {
                params = [secret];
            }

            calls[i] = { methodName: arg.methodName, params };
        }

        return this.#call({ jsonrpc: '2.0', id: this.#id++, method: 'system.multicall', params: [calls] });
    }

    connect() {
        clearTimeout(this.#tick);
        this.#tries = 0;
        this.#open();
    }

    disconnect() {
        clearTimeout(this.#tick);
        this.#tries = Infinity;
        this.#close();
    }
}
