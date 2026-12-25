const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const DreameManager = require('../build/lib/dreame');
const { xiaomiProtocol } = require('../build/lib/xiaomiProtocol');
const { xiaomiB106euProtocol } = require('../build/lib/xiaomiB106euProtocol');

function asDreameAdapter(adapter) {
    return /** @type {import('../src/types/dreame').DreameAdapter} */ (/** @type {unknown} */ (adapter));
}

function createAdapter() {
    const states = new Map();
    const debugMessages = [];
    return {
        config: { pingInterval: 60_000 },
        namespace: 'mihome-vacuum.test',
        states,
        debugMessages,
        log: {
            debug: message => debugMessages.push(String(message)),
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined,
        },
        setTimeout: (callback, delay) => setTimeout(callback, delay),
        clearTimeout: timeout => clearTimeout(timeout),
        async setObjectNotExistsAsync() {},
        /** @type {Map<string, any>} */
        objects: new Map(),
        async getObjectAsync(id) {
            return this.objects.get(id) ?? null;
        },
        async extendObjectAsync(id, object) {
            const stored = this.objects.get(id) ?? {};
            this.objects.set(id, { ...stored, common: { ...stored.common, ...object.common } });
        },
        async delObjectAsync(id) {
            this.objects.delete(id);
        },
        async setStateAsync(id, state) {
            states.set(id, state);
        },
        async getStateAsync() {
            return this.dockState;
        },
        dockState: /** @type {{val: unknown} | null} */ (null),
    };
}

async function waitForManager() {
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
}

describe('DreameManager status polling', () => {
    it('preserves existing object metadata while creating missing Dreame objects', async () => {
        const adapter = createAdapter();
        const storedObjects = new Map([
            [
                'control.start',
                {
                    type: 'state',
                    common: { name: 'Custom start name', type: 'boolean', role: 'button' },
                    native: { userDefined: true },
                },
            ],
        ]);
        adapter.setObjectNotExistsAsync = async (id, object) => {
            if (!storedObjects.has(id)) {
                storedObjects.set(id, object);
            }
        };
        let callCount = 0;
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async () => {
                callCount++;
                return callCount === 1 ? { result: [{ code: -1 }] } : { result: [] };
            },
        });

        await manager.ready;
        await manager.close();

        assert.deepEqual(storedObjects.get('control.start'), {
            type: 'state',
            common: { name: 'Custom start name', type: 'boolean', role: 'button' },
            native: { userDefined: true },
        });
        assert.equal(storedObjects.has('info.battery'), true);
        assert.equal(storedObjects.has('history.total_time'), true);
    });

    it('handles a failed optional wash-base probe without exposing the failure', async () => {
        const adapter = createAdapter();
        let callCount = 0;
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async () => {
                callCount++;
                if (callCount === 1) {
                    throw new Error('SENSITIVE_WASH_BASE_PROBE_MARKER');
                }
                return { result: [] };
            },
        });

        await manager.ready;
        await waitForManager();
        await manager.close();

        assert.equal(adapter.debugMessages.includes('Could not determine wash base availability'), true);
        assert.equal(adapter.debugMessages.join('\n').includes('SENSITIVE_WASH_BASE_PROBE_MARKER'), false);
    });

    it('does not log complete Dreame property responses', async () => {
        const adapter = createAdapter();
        let callCount = 0;
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async (_method, params) => {
                callCount++;
                if (callCount === 1) {
                    return { result: [{ code: -1 }] };
                }
                if (callCount === 2) {
                    const properties = /** @type {any[]} */ (/** @type {unknown} */ (params));
                    return {
                        result: [{ ...properties[0], value: 'SENSITIVE_DREAME_MARKER', code: 0 }],
                    };
                }
                return { result: [] };
            },
        });

        await waitForManager();
        await manager.close();

        assert.equal(adapter.debugMessages.join('\n').includes('SENSITIVE_DREAME_MARKER'), false);
    });

    it('keeps state writes isolated between adapter instances', async () => {
        const firstAdapter = createAdapter();
        const secondAdapter = createAdapter();
        let firstCallCount = 0;
        let firstPropertyRequest = [];
        /** @type {(value: any) => void} */
        let resolvePollStarted = _value => undefined;
        const pollStarted = new Promise(resolve => {
            resolvePollStarted = resolve;
        });
        /** @type {(value: any) => void} */
        let releasePoll = _value => undefined;
        const pollResult = new Promise(resolve => {
            releasePoll = resolve;
        });
        const firstManager = new DreameManager(asDreameAdapter(firstAdapter), {
            sendMessage: async (_method, params) => {
                firstCallCount++;
                if (firstCallCount === 1) {
                    return { result: [{ code: -1 }] };
                }
                if (firstCallCount === 2) {
                    firstPropertyRequest = /** @type {any[]} */ (/** @type {unknown} */ (params));
                    resolvePollStarted(undefined);
                    return pollResult;
                }
                return { result: [] };
            },
        });

        await pollStarted;
        let secondCallCount = 0;
        const secondManager = new DreameManager(asDreameAdapter(secondAdapter), {
            sendMessage: async () => {
                secondCallCount++;
                return secondCallCount === 1 ? { result: [{ code: -1 }] } : { result: [] };
            },
        });
        await waitForManager();
        releasePoll({
            result: [{ ...firstPropertyRequest[0], value: 1, code: 0 }],
        });
        await waitForManager();
        await firstManager.close();
        await secondManager.close();

        // the status also sets info.is_cleaning
        assert.deepEqual([...firstAdapter.states.keys()].sort(), ['info.is_cleaning', 'info.state']);
        assert.equal(secondAdapter.states.size, 0);
    });

    it('does not continue or reschedule an in-flight chunk after close', async () => {
        const adapter = createAdapter();
        let callCount = 0;
        /** @type {(value: any) => void} */
        let resolvePollStarted = _value => undefined;
        const pollStarted = new Promise(resolve => {
            resolvePollStarted = resolve;
        });
        /** @type {(value: any) => void} */
        let releasePoll = _value => undefined;
        const pollResult = new Promise(resolve => {
            releasePoll = resolve;
        });
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async () => {
                callCount++;
                if (callCount === 1) {
                    return { result: [{ code: -1 }] };
                }
                resolvePollStarted(undefined);
                return pollResult;
            },
        });

        await pollStarted;
        await manager.close();
        releasePoll({ result: [] });
        await waitForManager();

        assert.equal(callCount, 2);
        assert.equal(adapter.states.size, 0);
        assert.deepEqual(manager.globalTimeouts, {});
    });
});

describe('DreameManager info.is_cleaning (#1347)', () => {
    it('sets info.is_cleaning together with info.state', () => {
        const originalMain = DreameManager.prototype.main;
        DreameManager.prototype.main = async () => undefined;
        let manager;
        const adapter = createAdapter();
        try {
            manager = new DreameManager(asDreameAdapter(adapter), { sendMessage: async () => ({}) });
        } finally {
            DreameManager.prototype.main = originalMain;
        }
        const state = { did: '', siid: 2, piid: 1, control: 'info.state', control_mapping: { 5: 1, 6: 5, 31: 12 }, type: 'int' };
        const results = [1, 5, 12].map(value => {
            manager.updateObjectValue(state, 'info.state', { did: '', siid: 2, piid: 1, code: 0, value });
            return [adapter.states.get('info.state').val, adapter.states.get('info.is_cleaning').val];
        });

        assert.deepEqual(results, [
            [5, true],
            [6, false],
            [31, true],
        ]);
    });
});

describe('DreameManager TypeScript runtime', () => {
    function createIdleManager(Manager, adapter, miio) {
        const originalMain = Manager.prototype.main;
        Manager.prototype.main = async () => undefined;
        try {
            return new Manager(adapter, miio);
        } finally {
            Manager.prototype.main = originalMain;
        }
    }

    it('matches every reviewed MIOT protocol catalog and polling property', async () => {
        const response = { result: [{ code: -1 }] };
        const manager = createIdleManager(DreameManager, createAdapter(), { sendMessage: async () => response });
        const catalogs = {
            DreameWaterVolumes: DreameManager.DreameWaterVolumes,
            DreameErrors: DreameManager.DreameErrors,
            DreameState: DreameManager.DreameState,
            DreameWashBaseState: DreameManager.DreameWashBaseState,
            DreameProperties: DreameManager.DreameProperties,
            DreameActions: DreameManager.DreameActions,
            DreameBlockedObjects: DreameManager.DreameBlockedObjects,
            PARAMS: manager.PARAMS,
        };
        const digest = crypto.createHash('sha256').update(JSON.stringify(catalogs)).digest('hex');

        assert.equal(digest, '77db27fdcf715ad4b336646c07420139ad89e7fd67c163741c705523d804b096');
        assert.equal(manager.PARAMS.length, 18);
        assert.equal(Object.keys(DreameManager.DreameProperties).length, 122);
        assert.equal(Object.keys(DreameManager.DreameActions).length, 28);
        await waitForManager();
        assert.equal(manager.washBaseAvailable, false);
        await manager.close();
    });

    it('preserves object creation, chunked polling, mappings, and special charging values', async () => {
        const runScenario = async Manager => {
            const adapter = createAdapter();
            const objectIds = [];
            adapter.setObjectNotExistsAsync = async id => {
                objectIds.push(id);
            };
            let calls = 0;
            const manager = new Manager(adapter, {
                sendMessage: async (_method, params) => {
                    calls++;
                    if (calls === 1) {
                        return { result: [{ code: -1 }] };
                    }
                    return {
                        result: params.slice(0, 4).map((property, index) => ({
                            ...property,
                            code: 0,
                            value: [3, 0, 81, 1][index],
                        })),
                    };
                },
            });
            await waitForManager();
            await manager.close();
            return {
                objectIds,
                states: [...adapter.states],
                calls,
                logs: adapter.debugMessages,
                timeouts: manager.globalTimeouts,
            };
        };

        const result = await runScenario(DreameManager);

        assert.equal(result.objectIds.includes('info.battery'), true);
        assert.equal(result.objectIds.includes('history.total_time'), true);
        assert.deepEqual(result.states.find(([id]) => id === 'info.state'), ['info.state', { val: 10, ack: true }]);
        assert.deepEqual(result.states.find(([id]) => id === 'info.is_cleaning'), [
            'info.is_cleaning',
            { val: false, ack: true },
        ]);
        assert.equal(result.objectIds.includes('info.is_cleaning'), true);
        assert.deepEqual(result.states.find(([id]) => id === 'info.is_charging'), [
            'info.is_charging',
            { val: true, ack: true },
        ]);
        assert.equal(result.calls >= 2, true);
        assert.deepEqual(result.timeouts, {});
        assert.equal(result.logs.some(message => message.includes('value')), false);
    });

    it('preserves property writes, actions, and their current acknowledgement contract', async () => {
        const runScenario = async Manager => {
            const adapter = createAdapter();
            const calls = [];
            const manager = createIdleManager(Manager, adapter, {
                sendMessage: async (method, params) => {
                    calls.push({ method, params });
                    if (method === 'action') {
                        return { result: { code: 0 } };
                    }
                    return { result: [{ code: 0 }] };
                },
            });
            await waitForManager();
            calls.length = 0;
            manager.getStates = async () => undefined;

            await manager.stateChange('mihome-vacuum.test.setting.water_grade', { val: '11', ack: false });
            await manager.stateChange('mihome-vacuum.test.control.start', { val: true, ack: false });
            await manager.stateChange('mihome-vacuum.test.control.find', { val: true, ack: false });
            await manager.close();
            return { calls, states: [...adapter.states] };
        };

        const result = await runScenario(DreameManager);

        assert.equal(result.calls[0].method, 'set_properties');
        assert.equal(result.calls[0].params[0].value, 1);
        assert.deepEqual(
            result.calls.slice(1).map(call => [call.params.siid, call.params.aiid]),
            [
                [2, 1],
                [7, 1],
            ],
        );
        assert.equal(result.states.length, 0);
    });

    it('preserves all wash-base command decisions and idempotent shutdown', async () => {
        const runScenario = async Manager => {
            const adapter = createAdapter();
            const calls = [];
            const manager = createIdleManager(Manager, adapter, {
                sendMessage: async (method, params) => {
                    calls.push({ method, params });
                    return method === 'action' ? { result: { code: 0 } } : { result: [{ code: -1 }] };
                },
            });
            await waitForManager();
            calls.length = 0;
            manager.washBaseAvailable = true;
            manager.getStates = async () => undefined;

            adapter.dockState = { val: 4 };
            await manager.doCustomHandling('control.washMop');
            adapter.dockState = { val: 1 };
            await manager.doCustomHandling('control.pauseWashMop');
            adapter.dockState = { val: 0 };
            await manager.doCustomHandling('control.startDrying');
            adapter.dockState = { val: 2 };
            await manager.doCustomHandling('control.stopDrying');
            await manager.close();
            await manager.close();
            return { calls, states: [...adapter.states], timeouts: manager.globalTimeouts };
        };

        const result = await runScenario(DreameManager);

        assert.deepEqual(
            result.calls.map(call => call.params.in[0].value),
            ['1,1', '1,0', '3,0'],
        );
        assert.deepEqual(result.timeouts, {});
    });

    it('stops during a pending chunk after a safely redacted probe failure', async () => {
        const adapter = createAdapter();
        let calls = 0;
        /** @type {() => void} */
        let markPollStarted = () => undefined;
        const pollStarted = new Promise(resolve => {
            markPollStarted = () => resolve(undefined);
        });
        /** @type {(value: unknown) => void} */
        let releasePoll = _value => undefined;
        const pollResult = new Promise(resolve => {
            releasePoll = resolve;
        });
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async () => {
                calls++;
                if (calls === 1) {
                    throw new Error('synthetic-sensitive-wash-probe');
                }
                markPollStarted();
                return pollResult;
            },
        });

        await pollStarted;
        await manager.close();
        releasePoll({ result: [] });
        await waitForManager();

        assert.equal(calls, 2);
        assert.equal(adapter.states.size, 0);
        assert.deepEqual(manager.globalTimeouts, {});
        assert.equal(adapter.debugMessages.join('\n').includes('synthetic-sensitive-wash-probe'), false);
    });

    it('reports devices without MIoT support instead of treating unknown_method as success (#1250)', async () => {
        const adapter = createAdapter();
        const warnMessages = [];
        adapter.log.warn = message => warnMessages.push(String(message));
        const calls = [];
        const manager = createIdleManager(DreameManager, adapter, {
            sendMessage: async (method, params) => {
                calls.push({ method, params });
                return { result: 'unknown_method' };
            },
        });
        await waitForManager();

        await manager.getStates();
        const actionResult = await manager.sendActionToDevice(DreameManager.DreameActions.START);
        await manager.stateChange('mihome-vacuum.test.setting.water_grade', { val: '11', ack: false });
        await manager.close();

        assert.equal(actionResult, false);
        assert.equal(adapter.states.size, 0);
        assert.equal(warnMessages.length, 1);
        assert.match(warnMessages[0], /unknown_method/);
        assert.match(warnMessages[0], /"Auto"/);
        assert.equal(adapter.debugMessages.includes('Action successfull!'), false);
        assert.equal(adapter.debugMessages.includes('Received Dreame property response'), false);
        assert.equal(calls.filter(call => call.method === 'get_properties').length > 1, true);
    });
});

describe('DreameManager with Xiaomi protocol (xiaomi.vacuum.d109gl, #1011)', () => {
    it('sends the side brush reset as 13/1 and never touches the vacuum-map service', async () => {
        const adapter = createAdapter();
        const calls = [];
        const manager = new DreameManager(
            asDreameAdapter(adapter),
            {
                sendMessage: async (method, params) => {
                    calls.push({ method, params });
                    return method === 'action' ? { result: { code: 0 } } : { result: [] };
                },
            },
            xiaomiProtocol,
        );
        await manager.ready;
        await waitForManager();
        manager.getStates = async () => undefined;
        calls.length = 0;

        await manager.stateChange('mihome-vacuum.test.consumable.side_brush_reset', { val: true, ack: false });
        await manager.close();

        const actions = calls.filter(call => call.method === 'action');
        assert.deepEqual(actions.map(call => [call.params.siid, call.params.aiid]), [[13, 1]]);
        assert.equal(Object.values(xiaomiProtocol.DreameActions).some(action => action.siid === 10), false);
    });

    it('requests at most 8 properties and skips the wash-base probe', async () => {
        const adapter = createAdapter();
        const requests = [];
        const manager = new DreameManager(
            asDreameAdapter(adapter),
            {
                sendMessage: async (method, params) => {
                    requests.push({ method, params });
                    return { result: [] };
                },
            },
            xiaomiProtocol,
        );
        await manager.ready;
        await waitForManager();
        await manager.close();

        const propertyRequests = requests.filter(request => request.method === 'get_properties');
        assert.equal(propertyRequests.length > 1, true);
        assert.equal(propertyRequests.every(request => request.params.length <= 8), true);
        const requestedProperties = propertyRequests.flatMap(request => request.params);
        assert.equal(requestedProperties.some(property => property.siid === 4 && property.piid === 25), false);
        assert.equal(manager.washBaseAvailable, false);
    });

    it('maps status, charging and cleaning time from the device answer', async () => {
        const adapter = createAdapter();
        const objectIds = [];
        adapter.setObjectNotExistsAsync = async id => {
            objectIds.push(id);
        };
        const values = { '2.2': 2, '2.6': 200, '2.7': 60, '3.1': 100, '3.2': 1, '13.1': 80 };
        const manager = new DreameManager(
            asDreameAdapter(adapter),
            {
                sendMessage: async (_method, params) => ({
                    // the device replaces the did in its answer
                    result: params.map(property => ({
                        did: '123456789',
                        siid: property.siid,
                        piid: property.piid,
                        code: 0,
                        value: values[`${property.siid}.${property.piid}`] ?? 0,
                    })),
                }),
            },
            xiaomiProtocol,
        );
        await manager.ready;
        await waitForManager();
        await manager.close();

        assert.deepEqual(adapter.states.get('info.state'), { val: 8, ack: true });
        assert.deepEqual(adapter.states.get('info.cleanedtime'), { val: 1, ack: true });
        // the device reports 0.01 m²
        assert.deepEqual(adapter.states.get('info.cleanedarea'), { val: 2, ack: true });
        assert.deepEqual(adapter.states.get('info.battery'), { val: 100, ack: true });
        assert.deepEqual(adapter.states.get('info.is_charging'), { val: true, ack: true });
        assert.deepEqual(adapter.states.get('consumable.side_brush'), { val: 80, ack: true });
        assert.equal(objectIds.includes('consumable.sensors_reset'), false);
        assert.equal(objectIds.includes('info.dock_state'), false);
    });

    it('maps the mop status values and sets info.is_cleaning', async () => {
        const results = [];
        for (const status of [7, 16, 17]) {
            const adapter = createAdapter();
            const manager = new DreameManager(
                asDreameAdapter(adapter),
                createDevice({ '2.2': status }),
                xiaomiProtocol,
            );
            await manager.ready;
            await waitForManager();
            await manager.close();
            results.push([status, adapter.states.get('info.state').val, adapter.states.get('info.is_cleaning').val]);
        }

        assert.deepEqual(results, [
            [7, 26, false],
            [16, 31, true],
            [17, 30, true],
        ]);
    });

    it('maps unknown status values to unknown instead of guessing', () => {
        const manager = new DreameManager(
            asDreameAdapter(createAdapter()),
            { sendMessage: async () => ({ result: [] }) },
            xiaomiProtocol,
        );
        void manager.close();

        assert.equal(manager.mapDeviceValueToStateValue(21, xiaomiProtocol.DreameProperties.STATE), 0);
        assert.equal(manager.mapDeviceValueToStateValue(9, xiaomiProtocol.DreameProperties.STATE), '34');
    });
});

/**
 * Creates a fake device that answers get_properties from a table of siid.piid values and records every request.
 *
 * @param {Record<string, unknown>} values device values by "siid.piid"
 */
function createDevice(values) {
    /** @type {{method: string, params: any}[]} */
    const calls = [];
    return {
        calls,
        sendMessage: async (/** @type {string} */ method, /** @type {any} */ params) => {
            calls.push({ method, params });
            if (method === 'get_properties') {
                return {
                    result: params.map(property => ({
                        did: '123456789',
                        siid: property.siid,
                        piid: property.piid,
                        code: 0,
                        value: values[`${property.siid}.${property.piid}`] ?? 0,
                    })),
                };
            }
            return { result: method === 'action' ? { code: 0 } : [{ code: 0 }] };
        },
    };
}

describe('DreameManager clean-up for Xiaomi models (#1011, #1281)', () => {
    for (const [name, protocol] of [
        ['d109gl', xiaomiProtocol],
        ['b106eu', xiaomiB106euProtocol],
    ]) {
        it(`creates none of the obsolete objects again (${name})`, async () => {
            const adapter = createAdapter();
            const objectIds = [];
            adapter.setObjectNotExistsAsync = async id => {
                objectIds.push(id);
            };
            const manager = new DreameManager(asDreameAdapter(adapter), createDevice({}), protocol);
            await manager.ready;
            await waitForManager();
            await manager.close();

            assert.deepEqual(
                (protocol.DreameObsoleteObjects ?? []).filter(id => objectIds.includes(id)),
                [],
            );
            assert.equal(objectIds.includes('history'), false);
        });
    }

    it('deletes the objects of the Dreame mapping and replaces the Roborock ranges', async () => {
        const adapter = createAdapter();
        for (const id of [
            'control.start',
            'control.washMop',
            'consumable.sensors',
            'consumable.sensors_reset',
            'history.total_time',
            'history',
            'info.dock_state',
            'setting.suction_grade',
        ]) {
            adapter.objects.set(id, { type: 'state', common: { name: id } });
        }
        adapter.objects.set('info.error', {
            type: 'state',
            common: { name: 'Error', type: 'number', max: 120, states: { 0: 'No error' }, custom: { 'history.0': {} } },
        });
        adapter.objects.set('control.sound_volume', {
            type: 'state',
            common: { name: 'sound volume', type: 'number', min: 30, max: 100, unit: '%' },
        });
        const manager = new DreameManager(asDreameAdapter(adapter), createDevice({}), xiaomiProtocol);
        await manager.ready;
        await waitForManager();
        await manager.close();

        assert.deepEqual([...adapter.objects.keys()].sort(), ['control.sound_volume', 'control.start', 'info.error']);
        assert.deepEqual(adapter.objects.get('info.error').common, {
            name: 'Error',
            type: 'number',
            max: 420000,
            states: { 0: 'No error' },
            custom: { 'history.0': {} },
        });
        assert.deepEqual(adapter.objects.get('control.sound_volume').common, {
            name: 'sound volume',
            type: 'number',
            min: 0,
            max: 100,
            unit: '%',
        });
    });

    for (const [name, protocol] of [
        ['d109gl', xiaomiProtocol],
        ['b106eu', xiaomiB106euProtocol],
    ]) {
        it(`raises the max of an info.state object created by an older version (${name})`, async () => {
            const adapter = createAdapter();
            adapter.objects.set('info.state', {
                type: 'state',
                common: { name: 'Vacuum state', type: 'number', max: 30, states: { 5: 'Cleaning' } },
            });
            const manager = new DreameManager(asDreameAdapter(adapter), createDevice({}), protocol);
            await manager.ready;
            await waitForManager();
            await manager.close();

            assert.deepEqual(adapter.objects.get('info.state').common, {
                name: 'Vacuum state',
                type: 'number',
                max: 40,
                states: { 5: 'Cleaning' },
            });
        });
    }

    it('keeps the objects of the default Dreame mapping', async () => {
        const adapter = createAdapter();
        adapter.objects.set('info.dock_state', { type: 'state', common: { name: 'dock' } });
        adapter.objects.set('info.error', { type: 'state', common: { name: 'Error', max: 120 } });
        let callCount = 0;
        const manager = new DreameManager(asDreameAdapter(adapter), {
            sendMessage: async () => {
                callCount++;
                return callCount === 1 ? { result: [{ code: -1 }] } : { result: [] };
            },
        });
        await manager.ready;
        await manager.close();

        assert.equal(adapter.objects.has('info.dock_state'), true);
        assert.equal(adapter.objects.get('info.error').common.max, 120);
    });
});

describe('DreameManager with Xiaomi protocol (xiaomi.vacuum.b106eu, #1281)', () => {
    it('maps status, notices, charging, volume and the sweep service from one request', async () => {
        const adapter = createAdapter();
        const objectIds = [];
        adapter.setObjectNotExistsAsync = async id => {
            objectIds.push(id);
        };
        // docked and fully charged, values from #1281
        const device = createDevice({
            '2.1': 4,
            '2.2': 2105,
            '3.1': 100,
            '4.2': 6,
            '7.5': 1,
            '7.6': 2,
            '7.8': 100,
            '7.10': 48,
            '7.12': 0,
            '7.14': 93,
            '7.22': 14,
            '7.23': 7,
            '12.1': 1,
        });
        const manager = new DreameManager(asDreameAdapter(adapter), device, xiaomiB106euProtocol);
        await manager.ready;
        await waitForManager();
        await manager.close();

        const requests = device.calls.filter(call => call.method === 'get_properties');
        assert.equal(requests.length, 1);
        assert.equal(requests[0].params.filter(property => property.siid === 2 && property.piid === 1).length, 1);
        const expected = {
            'info.state': 8,
            'info.error': 0,
            'info.is_charging': true,
            'info.battery': 100,
            'control.sound_volume': 60,
            'setting.suction_grade': 1,
            'setting.water_grade': 13,
            'consumable.side_brush': 100,
            'consumable.main_brush': 48,
            'consumable.filter': 0,
            'consumable.mop_pad': 93,
            'info.cleanedtime': 14,
            'info.cleanedarea': 7,
            'info.dnd': true,
        };
        for (const [id, val] of Object.entries(expected)) {
            assert.deepEqual(adapter.states.get(id), { val, ack: true }, id);
        }
        assert.equal(objectIds.includes('control.find'), false);
        assert.equal(objectIds.includes('setting.water_grade'), true);
        assert.equal(objectIds.includes('consumable.mop_pad_reset'), true);
        assert.equal(objectIds.includes('consumable.sensors'), false);
        assert.equal(objectIds.includes('info.dock_state'), false);
    });

    it('maps the device status and keeps real errors', () => {
        const manager = new DreameManager(asDreameAdapter(createAdapter()), createDevice({}), xiaomiB106euProtocol);
        void manager.close();
        const { STATE, ERROR } = xiaomiB106euProtocol.DreameProperties;
        const state = value => Number(manager.mapDeviceValueToStateValue(value, STATE));

        // idle, paused, returning, sweeping, vacuum and mop, unknown
        assert.deepEqual([1, 2, 3, 5, 6, 9].map(state), [3, 10, 6, 5, 31, 0]);
        assert.equal(ERROR.convert?.(501), 501);
        assert.equal(ERROR.convert?.(2110), 0);
    });

    it('sends the actions of the spec and the consumable index with the reset', async () => {
        const adapter = createAdapter();
        const device = createDevice({});
        const manager = new DreameManager(asDreameAdapter(adapter), device, xiaomiB106euProtocol);
        await manager.ready;
        await waitForManager();
        manager.getStates = async () => undefined;
        device.calls.length = 0;

        for (const id of [
            'control.start',
            'control.pause',
            'control.home',
            'control.find',
            'consumable.side_brush_reset',
            'consumable.mop_pad_reset',
        ]) {
            await manager.stateChange(`mihome-vacuum.test.${id}`, { val: true, ack: false });
        }
        await manager.close();

        assert.deepEqual(
            device.calls.map(call => [call.method, call.params.siid, call.params.aiid, call.params.in]),
            [
                ['action', 2, 1, '[]'],
                ['action', 2, 2, '[]'],
                ['action', 3, 1, '[]'],
                ['action', 7, 1, [{ piid: 17, value: 2 }]],
                ['action', 7, 1, [{ piid: 17, value: 4 }]],
            ],
        );
    });

    it('writes volume and water level in device units', async () => {
        const adapter = createAdapter();
        const device = createDevice({});
        const manager = new DreameManager(asDreameAdapter(adapter), device, xiaomiB106euProtocol);
        await manager.ready;
        await waitForManager();
        manager.getStates = async () => undefined;
        device.calls.length = 0;

        await manager.stateChange('mihome-vacuum.test.control.sound_volume', { val: 60, ack: false });
        await manager.stateChange('mihome-vacuum.test.setting.water_grade', { val: 11, ack: false });
        await manager.close();

        assert.deepEqual(
            device.calls.map(call => [call.method, call.params[0].siid, call.params[0].piid, call.params[0].value]),
            [
                ['set_properties', 4, 2, 6],
                ['set_properties', 7, 6, 0],
            ],
        );
    });
});
