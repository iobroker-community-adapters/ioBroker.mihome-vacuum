import type { DreameActionDefinition, DreamePropertyDefinition, DreameProtocolModule } from '../types/dreame';

/*
 * MIoT mapping for Xiaomi models with their own spec instead of the Dreame layout (#1011):
 * xiaomi.vacuum.d109gl (X20 Max) and xiaomi.vacuum.d102gl,
 * urn:miot-spec-v2:device:vacuum:0000A006:xiaomi-d109gl:2
 */

// Device values of status (2.2)
const XiaomiState: Record<string, number> = {
    UNKNOWN: -1,
    IDLE: 1,
    CHARGING: 2,
    SWEEPING: 4,
    PAUSED: 5,
    RETURNING: 6,
    GO_WASH: 7,
    CHARGING_COMPLETED: 9,
    SWEEPING_AND_MOPPING: 16,
    MOPPING: 17,
};

const XiaomiProperties: Record<string, DreamePropertyDefinition> = {
    STATE: {
        did: '',
        siid: 2,
        piid: 2,
        control: 'info.state',
        // keys are the info.state values also used by the Dreame mapping
        control_mapping: {
            3: XiaomiState.IDLE,
            5: XiaomiState.SWEEPING,
            6: XiaomiState.RETURNING,
            8: XiaomiState.CHARGING,
            10: XiaomiState.PAUSED,
            26: XiaomiState.GO_WASH,
            30: XiaomiState.MOPPING,
            31: XiaomiState.SWEEPING_AND_MOPPING,
            34: XiaomiState.CHARGING_COMPLETED,
        },
        // all other status values are not mapped yet
        control_fallback: 0,
        type: 'int',
    },
    ERROR: { did: '', siid: 2, piid: 3, control: 'info.error', type: 'int' },
    // device reports 0.01 m², state is in m²
    CLEANED_AREA: {
        did: '',
        siid: 2,
        piid: 6,
        control: 'info.cleanedarea',
        convert: value => Number(value) / 100,
    },
    // device reports seconds, state is in minutes
    CLEANING_TIME: {
        did: '',
        siid: 2,
        piid: 7,
        control: 'info.cleanedtime',
        convert: value => Math.round(Number(value) / 60),
    },
    LAST_CLEAN_TIME: { did: '', siid: 2, piid: 17 },
    BATTERY_LEVEL: { did: '', siid: 3, piid: 1, control: 'info.battery' },
    CHARGING_STATUS: { did: '', siid: 3, piid: 2, control: 'info.is_charging' },
    VOLUME: { did: '', siid: 4, piid: 2, control: 'control.sound_volume', type: 'int' },
    MOP_PAD_LEFT: { did: '', siid: 9, piid: 1, control: 'consumable.mop_pad', type: 'int' },
    MOP_PAD_TIME_LEFT: { did: '', siid: 9, piid: 2 },
    DND: { did: '', siid: 11, piid: 1, control: 'info.dnd', type: 'boolean' },
    MAIN_BRUSH_LEFT: { did: '', siid: 12, piid: 1, control: 'consumable.main_brush', type: 'int' },
    MAIN_BRUSH_TIME_LEFT: { did: '', siid: 12, piid: 2 },
    SIDE_BRUSH_LEFT: { did: '', siid: 13, piid: 1, control: 'consumable.side_brush', type: 'int' },
    SIDE_BRUSH_TIME_LEFT: { did: '', siid: 13, piid: 2 },
    FILTER_LEFT: { did: '', siid: 14, piid: 1, control: 'consumable.filter', type: 'int' },
    FILTER_TIME_LEFT: { did: '', siid: 14, piid: 2 },
    DETERGENT_LEFT: { did: '', siid: 18, piid: 1 },
    DUST_BAG_LEFT: { did: '', siid: 19, piid: 1 },
    DUST_BAG_TIME_LEFT: { did: '', siid: 19, piid: 2 },
};

// No actions of siid 10 (vacuum-map): 10/1 is clear-map on these models
const XiaomiActions: Record<string, DreameActionDefinition> = {
    START: { did: '', siid: 2, aiid: 1, control: 'control.start' },
    STOP: { did: '', siid: 2, aiid: 2 },
    PAUSE: { did: '', siid: 2, aiid: 7, control: 'control.pause' },
    CHARGE: { did: '', siid: 3, aiid: 1, control: 'control.home' },
    LOCATE: { did: '', siid: 6, aiid: 1, control: 'control.find' },
    RESET_MOP_PAD: { did: '', siid: 9, aiid: 1, control: 'consumable.mop_pad_reset' },
    RESET_MAIN_BRUSH: { did: '', siid: 12, aiid: 1, control: 'consumable.main_brush_reset' },
    RESET_SIDE_BRUSH: { did: '', siid: 13, aiid: 1, control: 'consumable.side_brush_reset' },
    RESET_FILTER: { did: '', siid: 14, aiid: 1, control: 'consumable.filter_reset' },
    RESET_DUST_BAG: { did: '', siid: 19, aiid: 1 },
};

export const XiaomiBlockedObjects: string[] = [
    'carpet_mode',
    'clean_home',
    'clearQueue',
    'fan_power',
    'goTo',
    'pauseResume',
    'resumeRoomClean',
    'sound_volume_test',
    'spotclean',
    'zoneClean',
    'allTableHTML',
    'allTableJSON',

    'water_filter',
    'water_filter_reset',
    'strainer',
    'strainer_reset',
    'cleaning_brush',
    'cleaning_brush_reset',
    'dust_collection',
    'dust_collection_reset',

    'sensors',
    'sensors_reset',
    'suction_grade',
    'water_grade',
    'total_time',
    'total_cleanups',
    'total_area',

    'washMop',
    'pauseWashMop',
    'startDrying',
    'stopDrying',
    'dock_state',
];

// Created by the Dreame mapping of older versions; this mapping creates none of them again
export const XiaomiObsoleteObjects: string[] = [
    'setting.suction_grade',
    'setting.water_grade',
    'history.total_time',
    'history.total_cleanups',
    'history.total_area',
    'history.allTableJSON',
    'history.allTableHTML',
    'history',
    'consumable.sensors',
    'consumable.sensors_reset',
    'info.dock_state',
    'control.washMop',
    'control.pauseWashMop',
    'control.startDrying',
    'control.stopDrying',
];

// The stock objects carry the Roborock ranges: error codes up to 120, volume from 30 %.
// Objects of older adapter versions limit info.state to 30
const XiaomiObjectCommon: Record<string, Record<string, unknown>> = {
    'info.state': { max: 40 },
    'info.error': { max: 420000 },
    'control.sound_volume': { min: 0 },
};

export const xiaomiProtocol: DreameProtocolModule = {
    DreameWaterVolumes: {},
    DreameErrors: {},
    DreameState: XiaomiState,
    DreameWashBaseState: {},
    DreameProperties: XiaomiProperties,
    DreameActions: XiaomiActions,
    DreameBlockedObjects: XiaomiBlockedObjects,
    // the device does not answer requests with more than about 8 properties
    PropertyChunkSize: 8,
    DreameObsoleteObjects: XiaomiObsoleteObjects,
    DreameObjectCommon: XiaomiObjectCommon,
};
