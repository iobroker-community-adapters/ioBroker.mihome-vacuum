import objectsModule from './objects';
import { dreameProtocol as protocol } from './dreameProtocol';
import type {
    DreameActionDefinition,
    DreameAdapter,
    DreameMiioClient,
    DreameMiioResponse,
    DreameObjectDefinition,
    DreameObjectsModule,
    DreamePropertyDefinition,
    DreamePropertyValue,
    DreameProtocolModule,
    DreameState,
} from '../types/dreame';
import type { AdapterTimeout } from '../types/adapter';

const objects = objectsModule as DreameObjectsModule;
const {
    DreameWaterVolumes,
    DreameErrors,
    DreameState: DreameStates,
    DreameWashBaseState,
    DreameProperties,
    DreameActions,
    DreameBlockedObjects,
} = protocol;

function resultArray(response: DreameMiioResponse | null | undefined): DreamePropertyValue[] | null {
    return response && Array.isArray(response.result) ? (response.result as DreamePropertyValue[]) : null;
}

/**
 * Devices without MIoT support (e.g. Roborock) answer MIoT requests with `"unknown_method"` instead of an error.
 *
 * @param response miIO response of a MIoT request
 */
function isUnknownMethod(response: DreameMiioResponse | null | undefined): boolean {
    return response?.result === 'unknown_method';
}

class DreameManager {
    static readonly DreameWaterVolumes = DreameWaterVolumes;
    static readonly DreameErrors = DreameErrors;
    static readonly DreameState = DreameStates;
    static readonly DreameWashBaseState = DreameWashBaseState;
    static readonly DreameProperties = DreameProperties;
    static readonly DreameActions = DreameActions;
    static readonly DreameBlockedObjects = DreameBlockedObjects;

    readonly Miio: DreameMiioClient;
    readonly adapter: DreameAdapter;
    readonly properties: Record<string, DreamePropertyDefinition>;
    readonly actions: Record<string, DreameActionDefinition>;
    readonly blockedObjects: string[];
    readonly obsoleteObjects: string[];
    readonly objectCommon: Record<string, Record<string, unknown>>;
    readonly chunkSize: number;
    washBaseAvailable = false;
    globalTimeouts: Record<string, AdapterTimeout | undefined> = {};
    closed = false;
    miotUnsupportedWarned = false;
    readonly PARAMS: DreamePropertyDefinition[];
    readonly ready: Promise<void>;

    constructor(
        adapterInstance: DreameAdapter,
        Miio: DreameMiioClient,
        protocolModule: DreameProtocolModule = protocol,
    ) {
        this.Miio = Miio;
        this.adapter = adapterInstance;
        this.properties = protocolModule.DreameProperties;
        this.actions = protocolModule.DreameActions;
        this.blockedObjects = protocolModule.DreameBlockedObjects;
        this.obsoleteObjects = protocolModule.DreameObsoleteObjects ?? [];
        this.objectCommon = protocolModule.DreameObjectCommon ?? {};
        this.chunkSize = protocolModule.PropertyChunkSize ?? 15;
        const washBaseStatus = this.properties.SELF_WASH_BASE_STATUS;
        // the wash base status is only polled once the probe below found a wash base
        const pollingProperties =
            protocolModule.DreamePollingProperties ??
            Object.values(this.properties).filter(property => property.control && property !== washBaseStatus);
        this.PARAMS = [...pollingProperties];
        this.adapter.log.debug('select dreame protocol...');

        if (washBaseStatus) {
            const data = [
                {
                    did: '',
                    siid: washBaseStatus.siid,
                    piid: washBaseStatus.piid,
                },
            ];
            void this.Miio.sendMessage('get_properties', data)
                .then(result => {
                    if (this.closed) {
                        return;
                    }
                    const properties = resultArray(result);
                    if (properties?.[0] && properties[0].code != -1) {
                        this.washBaseAvailable = true;
                        this.PARAMS.push(washBaseStatus);
                        this.adapter.log.debug('Wash base found!');
                    } else {
                        this.adapter.log.debug('No wash base found!');
                    }
                })
                .catch(() => {
                    if (!this.closed) {
                        this.adapter.log.debug('Could not determine wash base availability');
                    }
                });
        }

        this.ready = this.main();
    }

    private async createObjects(prefix: string, definitions: DreameObjectDefinition[], logName: string): Promise<void> {
        const allowed = definitions.filter(object => !this.blockedObjects.includes(object._id));
        // a channel (empty id) whose states are all blocked is not created
        if (!allowed.some(object => object._id)) {
            return;
        }
        await Promise.all(
            allowed.map(async object => {
                const contents = await this.adapter.setObjectNotExistsAsync(
                    `${prefix}${object._id ? `.${object._id}` : ''}`,
                    object,
                );
                if (contents) {
                    this.adapter.log.debug(`Create ${logName}: ${JSON.stringify(contents)}`);
                }
            }),
        );
    }

    /** Deletes objects that older versions created with the Dreame mapping and that this model does not support */
    private async removeObsoleteObjects(): Promise<void> {
        // sequential, so that the states are gone before their channel
        for (const id of this.obsoleteObjects) {
            try {
                if (await this.adapter.getObjectAsync(id)) {
                    await this.adapter.delObjectAsync(id);
                    this.adapter.log.debug(`Deleted object ${id}, which this model does not support`);
                }
            } catch (error) {
                this.adapter.log.debug(`Could not delete object ${id}: ${String(error)}`);
            }
        }
    }

    /** Adapts common of existing objects to the model, e.g. removes the range of the Roborock error codes */
    private async updateObjectCommon(): Promise<void> {
        for (const [id, changes] of Object.entries(this.objectCommon)) {
            try {
                const object = await this.adapter.getObjectAsync(id);
                if (!object?.common) {
                    continue;
                }
                let changed = false;
                for (const [key, value] of Object.entries(changes)) {
                    if (value === null) {
                        if (key in object.common) {
                            delete object.common[key];
                            changed = true;
                        }
                    } else if (JSON.stringify(object.common[key]) !== JSON.stringify(value)) {
                        object.common[key] = value;
                        changed = true;
                    }
                }
                if (changed) {
                    await this.adapter.setObjectAsync(id, object);
                    this.adapter.log.debug(`Updated object ${id} for this model`);
                }
            } catch (error) {
                this.adapter.log.debug(`Could not update object ${id}: ${String(error)}`);
            }
        }
    }

    async init(): Promise<void> {
        await this.createObjects('control', objects.stockControl, 'State for control');
        await this.createObjects('info', objects.stockInfo, 'State for stockInfo');
        await this.createObjects('setting', objects.settings, 'State for settings');

        if (!this.blockedObjects.includes('consumable')) {
            await this.adapter.setObjectNotExistsAsync('consumable', objects.stockConsumable.channel);
            for (const item of Object.values(objects.stockConsumable.list)) {
                if (!this.blockedObjects.includes(item.state._id)) {
                    let contents = await this.adapter.setObjectNotExistsAsync(
                        `consumable.${item.state._id}`,
                        item.state,
                    );
                    if (contents) {
                        this.adapter.log.debug(`Create State for consumable: ${JSON.stringify(contents)}`);
                    }
                    contents = await this.adapter.setObjectNotExistsAsync(`consumable.${item.button._id}`, item.button);
                    if (contents) {
                        this.adapter.log.debug(`Create Button for consumable: ${JSON.stringify(contents)}`);
                    }
                }
            }
        }

        await this.createObjects('history', objects.stockHistory, 'State for stockHistory');
        this.adapter.log.debug('Get Status Wash Base to create objects.');
        if (this.washBaseAvailable) {
            await this.createObjects('control', objects.wash_base, 'Wash Base State for control');
            await this.createObjects('info', objects.wash_base_info, 'Wash Base State for info');
        }
        await this.removeObsoleteObjects();
        await this.updateObjectCommon();
        this.adapter.log.debug('Create State done!');
    }

    async main(): Promise<void> {
        await this.init();
        if (!this.closed) {
            void this.getStates();
        }
    }

    async getStates(): Promise<void> {
        if (this.closed) {
            return;
        }
        this.adapter.clearTimeout(this.globalTimeouts.getStates);
        let deviceData: DreameMiioResponse | null = null;
        this.adapter.log.debug('get params for Dreame');
        const chunkSize = this.chunkSize;
        for (let index = 0; index < this.PARAMS.length; index += chunkSize) {
            try {
                const request = this.PARAMS.slice(index, index + chunkSize).map(property => ({
                    did: '',
                    siid: property.siid,
                    piid: property.piid,
                }));
                this.adapter.log.debug(`Requesting ${request.length} Dreame properties`);
                deviceData = await this.Miio.sendMessage('get_properties', request);
                if (this.closed) {
                    return;
                }
                if (isUnknownMethod(deviceData)) {
                    this.warnMiotUnsupported('get_properties');
                    deviceData = null;
                } else {
                    this.adapter.log.debug('Received Dreame property response');
                }
            } catch {
                deviceData = null;
                if (this.closed) {
                    return;
                }
                this.adapter.log.debug('Could not receive Dreame properties');
            }

            const answer = resultArray(deviceData);
            // match by siid/piid only, some devices replace the did in the answer
            answer?.forEach(element => {
                for (const propertyDefinition of Object.values(this.properties)) {
                    if (
                        propertyDefinition.control !== undefined &&
                        propertyDefinition.siid == element.siid &&
                        propertyDefinition.piid == element.piid
                    ) {
                        this.updateObjectValue(propertyDefinition, propertyDefinition.control, element);
                    }
                }
            });
        }
        if (!this.closed) {
            this.globalTimeouts.getStates = this.adapter.setTimeout(
                () => void this.getStates(),
                this.adapter.config.pingInterval,
            );
        }
    }

    updateObjectValue(property: DreamePropertyDefinition, control: string, element: DreamePropertyValue): void {
        let value = property.convert ? property.convert(element.value) : element.value;
        if (!this.getSpecialHandlingValues(property.control, value)) {
            value = this.mapDeviceValueToStateValue(value, property);
            if (property.type === 'int') {
                value = Number.parseInt(String(value), 10);
            } else if (property.type === 'boolean') {
                value = Boolean(value);
            }
            void this.adapter.setStateAsync(control, { val: value, ack: true });
            this.adapter.log.debug(`Updated Dreame property: ${control}`);
        }
    }

    mapDeviceValueToStateValue(value: unknown, property: DreamePropertyDefinition): unknown {
        if (property.control_mapping !== undefined) {
            for (const [mappingKey, mappedValue] of Object.entries(property.control_mapping)) {
                if (Array.isArray(mappedValue)) {
                    if (mappedValue.some(newValue => newValue == value)) {
                        return mappingKey;
                    }
                } else if (mappedValue == value) {
                    return mappingKey;
                }
            }
            if (property.control_fallback !== undefined) {
                return property.control_fallback;
            }
        }
        return value;
    }

    getSpecialHandlingValues(control: string | undefined, dreameValue: unknown): boolean {
        if (!control || control !== this.properties.CHARGING_STATUS?.control) {
            return false;
        }
        const value = dreameValue == 1;
        void this.adapter.setStateAsync(control, { val: value, ack: true });
        this.adapter.log.debug(`Updated specially handled Dreame property: ${control}`);
        return true;
    }

    async stateChange(id: string, state: DreameState | null | undefined): Promise<void> {
        if (!state || state.ack) {
            return;
        }
        id = id.replace(`${this.adapter.namespace}.`, '');
        this.adapter.log.info(`State changed: ${id}`);
        if (await this.doCustomHandling(id)) {
            return;
        }

        let deviceData: DreameMiioResponse | boolean | null = null;
        try {
            for (const propertyDefinition of Object.values(this.properties)) {
                if (id == propertyDefinition.control) {
                    deviceData = await this.sendValueToDevice(propertyDefinition, state);
                }
            }
            if (deviceData && typeof deviceData === 'object' && isUnknownMethod(deviceData)) {
                this.warnMiotUnsupported('set_properties');
                return;
            }
            if (deviceData && typeof deviceData === 'object' && deviceData.result) {
                await this.getStates();
                return;
            }

            for (const actionDefinition of Object.values(this.actions)) {
                if (id == actionDefinition.control) {
                    deviceData = await this.sendActionToDevice(actionDefinition, actionDefinition.in);
                }
            }
            if (deviceData && typeof deviceData === 'object' && deviceData.result) {
                void this.adapter.setStateAsync(id, { val: false, ack: true });
                void this.getStates();
            }
        } catch {
            this.adapter.log.warn("Can't send Dreame command; please try again");
        }
    }

    async doCustomHandling(id: string): Promise<boolean> {
        this.adapter.log.debug('Going to do custom handling...');
        let result: boolean;
        switch (id) {
            case 'control.washMop':
                result = await this.washMop();
                break;
            case 'control.pauseWashMop':
                result = await this.pauseWashMop();
                break;
            case 'control.startDrying':
                result = await this.dryMop();
                break;
            case 'control.stopDrying':
                result = await this.stopDryingMop();
                break;
            default:
                this.adapter.log.debug('No custom handling defined!');
                return false;
        }
        if (result) {
            this.adapter.log.debug('Custom handling successful. Going to reset state of button!');
            void this.adapter.setStateAsync(id, { val: false, ack: true });
            void this.getStates();
        } else {
            this.adapter.log.error('Custom handling error! Leave button/action unacknowledged.');
        }
        return true;
    }

    async washMop(): Promise<boolean> {
        const state = await this.adapter.getStateAsync('info.dock_state');
        if (state?.val && state.val == DreameWashBaseState.PAUSED) {
            this.adapter.log.debug('Washing of mop paused. Send resume action!');
            return this.callWashBaseAction('1,1');
        }
        this.adapter.log.debug('Washing of mop paused. Send wash action!');
        return this.callWashBaseAction('2,1');
    }

    async pauseWashMop(): Promise<boolean> {
        const state = await this.adapter.getStateAsync('info.dock_state');
        if (state?.val && state.val == DreameWashBaseState.WASHING) {
            this.adapter.log.debug('Washing mop. Send pause action!');
            return this.callWashBaseAction('1,0');
        }
        this.adapter.log.debug('Not Washing mop.');
        return false;
    }

    async dryMop(): Promise<boolean> {
        const state = await this.adapter.getStateAsync('info.dock_state');
        if (state?.val && state.val != DreameWashBaseState.DRYING) {
            this.adapter.log.debug('Send dry action!');
            return this.callWashBaseAction('3,1');
        }
        return true;
    }

    async stopDryingMop(): Promise<boolean> {
        const state = await this.adapter.getStateAsync('info.dock_state');
        if (state?.val && state.val == DreameWashBaseState.DRYING) {
            this.adapter.log.debug('Mop is drying. Send stop action!');
            return this.callWashBaseAction('3,0');
        }
        this.adapter.log.info("Can't stop drying because robot is not in status drying!");
        return true;
    }

    async callWashBaseAction(parameters: string): Promise<boolean> {
        this.adapter.log.debug('Send washbase action');
        const cleaningProperties = this.properties.CLEANING_PROPERTIES;
        const startWashing = this.actions.START_WASHING;
        if (!this.washBaseAvailable || !cleaningProperties || !startWashing) {
            return false;
        }
        const actionParameters = [{ piid: cleaningProperties.piid, value: parameters }];
        return this.sendActionToDevice(startWashing, actionParameters);
    }

    async sendValueToDevice(
        propertyDefinition: DreamePropertyDefinition,
        state: DreameState,
    ): Promise<DreameMiioResponse> {
        let value = state.val;
        if (propertyDefinition.control_mapping !== undefined) {
            for (const [mappingKey, mappedValue] of Object.entries(propertyDefinition.control_mapping)) {
                if (mappingKey == value) {
                    value = mappedValue;
                }
            }
        }
        if (propertyDefinition.convertToDevice) {
            value = propertyDefinition.convertToDevice(value);
        }
        this.adapter.log.debug(`Changing Dreame property: ${propertyDefinition.control}`);
        return this.Miio.sendMessage('set_properties', [
            {
                did: propertyDefinition.did,
                siid: propertyDefinition.siid,
                piid: propertyDefinition.piid,
                value,
            },
        ]);
    }

    async sendActionToDevice(actionDefinition: DreameActionDefinition, parameters: unknown = '[]'): Promise<boolean> {
        this.adapter.log.debug(`Sending Dreame action: ${actionDefinition.control}`);
        const returnData = await this.Miio.sendMessage('action', {
            did: actionDefinition.did,
            siid: actionDefinition.siid,
            aiid: actionDefinition.aiid,
            in: parameters,
        });
        if (isUnknownMethod(returnData)) {
            this.warnMiotUnsupported('action');
            return false;
        }
        const result = asActionResult(returnData.result);
        if (result?.code == -1) {
            this.adapter.log.debug('Action failed! MIOT Action not available or data sent not correct.');
            return false;
        }
        this.adapter.log.debug('Action successfull!');
        return true;
    }

    /**
     * Logs once per manager that the device rejected MIoT requests, which points to a wrong manager setting.
     *
     * @param method MIoT method that the device rejected
     */
    warnMiotUnsupported(method: string): void {
        if (this.miotUnsupportedWarned) {
            this.adapter.log.debug(`Dreame request ${method} not supported by the device`);
            return;
        }
        this.miotUnsupportedWarned = true;
        this.adapter.log.warn(
            `The device answered the MIoT request ${method} with "unknown_method" and cannot be controlled by the Dreame/Xiaomi MIoT manager. Please set the manager to "Auto" in the instance settings.`,
        );
    }

    close(): Promise<void> {
        if (this.closed) {
            return Promise.resolve();
        }
        this.closed = true;
        for (const timeout of Object.values(this.globalTimeouts)) {
            if (timeout) {
                this.adapter.clearTimeout(timeout);
            }
        }
        this.globalTimeouts = {};
        return Promise.resolve();
    }
}

function asActionResult(value: unknown): { code?: number } | null {
    return value !== null && typeof value === 'object' ? value : null;
}

export = DreameManager;
