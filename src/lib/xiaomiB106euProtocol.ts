import type { DreameActionDefinition, DreamePropertyDefinition, DreameProtocolModule } from '../types/dreame';
import { XiaomiBlockedObjects, XiaomiObsoleteObjects } from './xiaomiProtocol';

/*
 * MIoT mapping for xiaomi.vacuum.b106eu (#1281),
 * urn:miot-spec-v2:device:vacuum:0000A006:xiaomi-b106eu:1.
 * Most values are in the sweep service (siid 7); the values were checked against the Xiaomi app in #1281.
 */

// Device values of status (2.1)
const B106euState: Record<string, number> = {
    UNKNOWN: -1,
    SLEEP: 0,
    IDLE: 1,
    PAUSED: 2,
    GO_CHARGING: 3,
    CHARGING: 4,
    SWEEPING: 5,
    // reported in the app mode "vacuum and mop"
    MOPPING: 6,
    SWEEPING_AND_MOPPING: 7,
    UPGRADE: 8,
};

// Values of consumable-index (7.17), input of reset-consumable (7/1)
const B106euConsumable = {
    MAIN_BRUSH: 1,
    SIDE_BRUSH: 2,
    FILTER: 3,
    MOP: 4,
};

const STATUS = { did: '', siid: 2, piid: 1 };

const B106euProperties: Record<string, DreamePropertyDefinition> = {
    STATE: {
        ...STATUS,
        control: 'info.state',
        // keys are the info.state values also used by the Dreame mapping
        control_mapping: {
            2: B106euState.SLEEP,
            3: B106euState.IDLE,
            5: B106euState.SWEEPING,
            6: B106euState.GO_CHARGING,
            8: B106euState.CHARGING,
            10: B106euState.PAUSED,
            14: B106euState.UPGRADE,
            31: [B106euState.MOPPING, B106euState.SWEEPING_AND_MOPPING],
        },
        control_fallback: 0,
        type: 'int',
    },
    // the device has no charging state, it is derived from the status
    CHARGING_STATUS: {
        ...STATUS,
        control: 'info.is_charging',
        convert: value => (value == B106euState.CHARGING ? 1 : 0),
    },
    // values from 2100 are notices (2103 charging, 2104 returning, 2105 fully charged, 2108/2110 start), no errors
    ERROR: {
        did: '',
        siid: 2,
        piid: 2,
        control: 'info.error',
        convert: value => (Number(value) >= 2100 ? 0 : value),
        type: 'int',
    },
    BATTERY_LEVEL: { did: '', siid: 3, piid: 1, control: 'info.battery' },
    // device volume is 0-10, state is in %
    VOLUME: {
        did: '',
        siid: 4,
        piid: 2,
        control: 'control.sound_volume',
        convert: value => Number(value) * 10,
        convertToDevice: value => Math.min(10, Math.max(0, Math.round(Number(value) / 10))),
        type: 'int',
    },
    SUCTION_LEVEL: { did: '', siid: 7, piid: 5, control: 'setting.suction_grade', type: 'int' },
    // keys are the states of setting.water_grade: Low, Normal, High
    WATER_VOLUME: {
        did: '',
        siid: 7,
        piid: 6,
        control: 'setting.water_grade',
        control_mapping: { 11: 0, 12: 1, 13: 2 },
        type: 'int',
    },
    SIDE_BRUSH_LEFT: { did: '', siid: 7, piid: 8, control: 'consumable.side_brush', type: 'int' },
    SIDE_BRUSH_TIME_LEFT: { did: '', siid: 7, piid: 9 },
    MAIN_BRUSH_LEFT: { did: '', siid: 7, piid: 10, control: 'consumable.main_brush', type: 'int' },
    MAIN_BRUSH_TIME_LEFT: { did: '', siid: 7, piid: 11 },
    FILTER_LEFT: { did: '', siid: 7, piid: 12, control: 'consumable.filter', type: 'int' },
    FILTER_TIME_LEFT: { did: '', siid: 7, piid: 13 },
    MOP_PAD_LEFT: { did: '', siid: 7, piid: 14, control: 'consumable.mop_pad', type: 'int' },
    MOP_PAD_TIME_LEFT: { did: '', siid: 7, piid: 15 },
    // minutes and m² of the current or last cleaning
    CLEANING_TIME: { did: '', siid: 7, piid: 22, control: 'info.cleanedtime', type: 'int' },
    CLEANED_AREA: { did: '', siid: 7, piid: 23, control: 'info.cleanedarea' },
    DND: { did: '', siid: 12, piid: 1, control: 'info.dnd', type: 'boolean' },
};

function resetConsumable(index: number, control: string): DreameActionDefinition {
    return { did: '', siid: 7, aiid: 1, control, in: [{ piid: 17, value: index }] };
}

// The model has no locate and no pause action: control.pause stops the cleaning (stop-sweeping)
const B106euActions: Record<string, DreameActionDefinition> = {
    START: { did: '', siid: 2, aiid: 1, control: 'control.start' },
    STOP: { did: '', siid: 2, aiid: 2, control: 'control.pause' },
    CHARGE: { did: '', siid: 3, aiid: 1, control: 'control.home' },
    RESET_MAIN_BRUSH: resetConsumable(B106euConsumable.MAIN_BRUSH, 'consumable.main_brush_reset'),
    RESET_SIDE_BRUSH: resetConsumable(B106euConsumable.SIDE_BRUSH, 'consumable.side_brush_reset'),
    RESET_FILTER: resetConsumable(B106euConsumable.FILTER, 'consumable.filter_reset'),
    RESET_MOP_PAD: resetConsumable(B106euConsumable.MOP, 'consumable.mop_pad_reset'),
};

const B106euBlockedObjects: string[] = [
    ...XiaomiBlockedObjects.filter(id => id !== 'suction_grade' && id !== 'water_grade'),
    'find',
];

const B106euObsoleteObjects: string[] = [
    'control.find',
    ...XiaomiObsoleteObjects.filter(id => !id.startsWith('setting.')),
];

// The stock objects carry the Roborock ranges: error codes up to 120, volume from 30 %.
// Objects of older adapter versions limit info.state to 30
const B106euObjectCommon: Record<string, Record<string, unknown>> = {
    'info.state': { max: 40 },
    'info.error': { max: 3000 },
    'control.sound_volume': { min: 0 },
};

// status (2.1) is requested once, it fills info.state and info.is_charging
const B106euPollingProperties = Object.values(B106euProperties).filter(
    property => property.control && property !== B106euProperties.CHARGING_STATUS,
);

export const xiaomiB106euProtocol: DreameProtocolModule = {
    DreameWaterVolumes: {},
    DreameErrors: {},
    DreameState: B106euState,
    DreameWashBaseState: {},
    DreameProperties: B106euProperties,
    DreameActions: B106euActions,
    DreameBlockedObjects: B106euBlockedObjects,
    DreamePollingProperties: B106euPollingProperties,
    DreameObsoleteObjects: B106euObsoleteObjects,
    DreameObjectCommon: B106euObjectCommon,
};
