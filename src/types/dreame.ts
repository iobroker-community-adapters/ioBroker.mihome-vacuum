import type { AdapterTimeout } from './adapter';

export interface DreameLogger {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

export interface DreameState {
    val: unknown;
    ack?: boolean;
}

export interface DreameObjectDefinition {
    _id: string;
    [key: string]: unknown;
}

export interface DreameObjectsModule {
    stockControl: DreameObjectDefinition[];
    stockInfo: DreameObjectDefinition[];
    settings: DreameObjectDefinition[];
    stockHistory: DreameObjectDefinition[];
    wash_base: DreameObjectDefinition[];
    wash_base_info: DreameObjectDefinition[];
    stockConsumable: {
        channel: DreameObjectDefinition;
        list: Record<string, { state: DreameObjectDefinition; button: DreameObjectDefinition }>;
    };
}

export interface DreameStoredObject {
    common?: Record<string, unknown>;
    [key: string]: unknown;
}

export interface DreameAdapter {
    namespace: string;
    config: { pingInterval: number };
    log: DreameLogger;
    setTimeout: (callback: () => void, delay: number) => AdapterTimeout | undefined;
    clearTimeout: (timeout: AdapterTimeout | undefined) => void;
    setObjectNotExistsAsync(id: string, object: DreameObjectDefinition): Promise<unknown>;
    getObjectAsync(id: string): Promise<DreameStoredObject | null | undefined>;
    extendObjectAsync(id: string, object: { common: Record<string, unknown> }): Promise<unknown>;
    delObjectAsync(id: string): Promise<unknown>;
    setStateAsync(id: string, state: { val: unknown; ack: true }): Promise<unknown>;
    getStateAsync(id: string): Promise<{ val: unknown } | null | undefined>;
}

export interface DreamePropertyDefinition {
    did: string;
    siid: number;
    piid: number;
    control?: string;
    control_mapping?: Record<string, unknown>;
    /** State value used when control_mapping has no entry for the device value */
    control_fallback?: unknown;
    /** Converts the raw device value before mapping, e.g. seconds to minutes */
    convert?: (value: unknown) => unknown;
    /** Converts a state value after mapping before it is sent to the device, the reverse of convert */
    convertToDevice?: (value: unknown) => unknown;
    type?: 'int' | 'boolean';
}

export interface DreameActionDefinition {
    did: string;
    siid: number;
    aiid: number;
    control?: string;
    /** Fixed input parameters of the action, e.g. the index of the consumable to reset */
    in?: { piid: number; value: unknown }[];
}

export interface DreamePropertyValue {
    siid: number;
    piid: number;
    value?: unknown;
    code?: number;
    [key: string]: unknown;
}

export interface DreameMiioResponse {
    result?: unknown;
    [key: string]: unknown;
}

export interface DreameMiioClient {
    sendMessage(method: string, params: unknown): Promise<DreameMiioResponse>;
}

export interface DreameProtocolModule {
    DreameWaterVolumes: Record<string, number>;
    DreameErrors: Record<string, number>;
    DreameState: Record<string, number>;
    DreameWashBaseState: Record<string, number>;
    DreameProperties: Record<string, DreamePropertyDefinition>;
    DreameActions: Record<string, DreameActionDefinition>;
    DreameBlockedObjects: string[];
    /** Polled properties in request order; defaults to all properties with a control (without wash base status) */
    DreamePollingProperties?: DreamePropertyDefinition[];
    /** Maximum number of properties per get_properties request */
    PropertyChunkSize?: number;
    /**
     * Objects (ids relative to the instance) that older adapter versions created for these models with the Dreame
     * mapping and that this mapping does not serve. They are deleted on start, children before their channel.
     */
    DreameObsoleteObjects?: string[];
    /** Values merged into `common` of existing objects (ids relative to the instance), e.g. the value range of the model */
    DreameObjectCommon?: Record<string, Record<string, unknown>>;
}
