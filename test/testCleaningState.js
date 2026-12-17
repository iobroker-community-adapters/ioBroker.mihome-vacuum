const assert = require('node:assert/strict');
const { isCleaningState, isViomiCleaningRunState } = require('../build/lib/cleaningState');
const objects = require('../build/lib/objects');

describe('cleaning state (#1347)', () => {
    it('treats only the cleaning values of info.state as cleaning', () => {
        const cleaning = [5, 7, 11, 17, 18, 30, 31, 32];
        for (let state = -1; state <= 40; state++) {
            assert.equal(isCleaningState(state), cleaning.includes(state), `info.state ${state}`);
        }
    });

    it('accepts info.state as a string as the MIoT mapping delivers it', () => {
        assert.equal(isCleaningState('5'), true);
        assert.equal(isCleaningState('8'), false);
        assert.equal(isCleaningState(undefined), false);
        assert.equal(isCleaningState(null), false);
    });

    it('treats cleaning, vacuuming and mopping as cleaning for the Viomi run_state', () => {
        assert.deepEqual(
            [0, 1, 2, 3, 4, 5, 6, 7].filter(runState => isViomiCleaningRunState(runState)),
            [3, 6, 7],
        );
    });

    it('defines info.is_cleaning as a read-only boolean', () => {
        const definition = objects.stockInfo.find(object => object._id === 'is_cleaning');
        assert.ok(definition);
        assert.equal(definition.common.type, 'boolean');
        assert.equal(definition.common.role, 'indicator.working');
        assert.equal(definition.common.read, true);
        assert.equal(definition.common.write, false);
    });
});
