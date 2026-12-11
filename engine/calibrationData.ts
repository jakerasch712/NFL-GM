/** The calibration that ships with the app, validated once at load. Shared by the match screen and the season loop. */
import { parseSimCalibration } from './simCalibration';
import simCalibrationJson from '../data/snapshots/sim-calibration.json';

export const CALIBRATION = parseSimCalibration(simCalibrationJson);
