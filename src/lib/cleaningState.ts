/**
 * Values of info.state that mean the robot is cleaning right now. The Roborock manager writes the device status
 * as it is, the Dreame and Xiaomi MIoT protocols map their status to the same codes:
 * 5 cleaning, 7 manual mode, 11 spot cleaning, 17 zone cleaning, 18 room cleaning, 30 mopping,
 * 31 cleaning and mopping, 32 remote clean.
 * Returning, charging, docking, emptying the bin, washing or drying the mop and pausing are not cleaning.
 */
const CLEANING_STATES: ReadonlySet<number> = new Set([5, 7, 11, 17, 18, 30, 31, 32]);

/** Values of the Viomi run_state that mean the robot is cleaning: 3 cleaning, 6 vacuuming and mopping, 7 mopping. */
const VIOMI_CLEANING_RUN_STATES: ReadonlySet<number> = new Set([3, 6, 7]);

/**
 * Tells if an info.state value means that the robot is cleaning.
 *
 * @param state value of info.state
 */
export function isCleaningState(state: unknown): boolean {
    return CLEANING_STATES.has(Number(state));
}

/**
 * Tells if a Viomi run_state value means that the robot is cleaning.
 *
 * @param runState value of the Viomi property run_state
 */
export function isViomiCleaningRunState(runState: unknown): boolean {
    return VIOMI_CLEANING_RUN_STATES.has(Number(runState));
}
