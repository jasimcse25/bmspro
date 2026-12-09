"""Built-in HVAC templates (API_SPECIFICATION §20, Phase 4).

Templates are **definitions in code**, not rows in a `hvac_templates`
DB table (recorded in DATABASE_SCHEMA §9.1). Applying a template is
explicit only — never automatic — and creates, in one transaction, a
system + equipment + IO points + hvac_profiles + one control-sequence
DRAFT (SDS); see `app/api/v1/hvac.py::apply_template`.

`{prefix}` in names/tags is replaced by the apply request's
`name_prefix` (default per template, e.g. `AHU-01`). Created rows are
labelled template-derived via `template_key` in the system/equipment/
IO-point `metadata` JSON (and in the sequence content header).

These are starter sets for engineering use: typical equipment, the
usual IO points, sensible default setpoints/schedules. They are not
a live control path and not a substitute for project-specific design.
"""
from __future__ import annotations

TEMPLATES: list[dict] = [
    {
        "key": "ahu",
        "name": "Air Handling Unit (AHU)",
        "description": "Single-zone AHU with supply fan, heating/cooling coils, "
                       "filters, dampers and supply/return temperature and humidity sensing.",
        "system_type": "hvac",
        "default_prefix": "AHU-01",
        "equipment": [
            {"name_template": "{prefix}", "tag_template": "{prefix}",
             "equipment_type": "ahu", "description": "Air handling unit"},
            {"name_template": "{prefix} Supply Fan", "tag_template": "{prefix}-SF",
             "equipment_type": "fan", "description": "AHU supply fan (VSD)"},
        ],
        "io_points": [
            {"tag_template": "{prefix}-SAT", "name": "Supply air temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "Supply air temperature sensor"},
            {"tag_template": "{prefix}-RAT", "name": "Return air temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "Return air temperature sensor"},
            {"tag_template": "{prefix}-SAH", "name": "Supply air humidity",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "%",
             "equipment_index": 0, "description": "Supply air relative humidity"},
            {"tag_template": "{prefix}-SF-STATUS", "name": "Supply fan status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 1, "description": "Supply fan run status"},
            {"tag_template": "{prefix}-SF-CMD", "name": "Supply fan command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 1, "description": "Supply fan start/stop command"},
            {"tag_template": "{prefix}-SF-SPD", "name": "Supply fan speed",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 1, "description": "Supply fan VSD speed command"},
            {"tag_template": "{prefix}-HCV", "name": "Heating coil valve",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Heating coil control valve"},
            {"tag_template": "{prefix}-CCV", "name": "Cooling coil valve",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Cooling coil control valve"},
            {"tag_template": "{prefix}-FILTER-DP", "name": "Filter differential pressure",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "Pa",
             "equipment_index": 0, "description": "Filter differential pressure"},
        ],
        "profiles": [
            {"name_template": "{prefix} supply air setpoint", "profile_type": "setpoint",
             "equipment_index": 0,
             "settings": {"supply_air_temperature_c": 22.0, "deadband_c": 1.0,
                          "heating_setpoint_c": 21.0, "cooling_setpoint_c": 23.0}},
            {"name_template": "{prefix} operating schedule", "profile_type": "schedule",
             "equipment_index": 0,
             "settings": {"occupied": {"start": "07:00", "end": "19:00", "days": ["mon", "tue", "wed", "thu", "fri"]},
                          "unoccupied_setback_c": 4.0}},
            {"name_template": "{prefix} operating mode", "profile_type": "operating_mode",
             "equipment_index": 0,
             "settings": {"modes": ["auto", "occupied", "unoccupied", "night_purge", "off"],
                          "default_mode": "auto"}},
        ],
        "sequence_outline": (
            "1. On occupied schedule, start the supply fan; prove run status within 30 s, "
            "otherwise raise an alarm and stop.\n"
            "2. Modulate the heating/cooling coil valves in sequence to maintain the "
            "supply air temperature setpoint (heating below setpoint minus deadband, "
            "cooling above setpoint plus deadband).\n"
            "3. Modulate fan speed to maintain duct static pressure / demand.\n"
            "4. On filter differential pressure above the alarm limit, raise a filter "
            "maintenance alarm.\n"
            "5. On unoccupied schedule, stop the fan and apply the unoccupied setback.\n"
            "6. Night purge runs the fan at low speed when outdoor conditions allow.\n"
            "7. Freeze protection: on low supply temperature, stop the fan, close the "
            "outdoor damper and open the heating valve."
        ),
    },
    {
        "key": "fcu",
        "name": "Fan Coil Unit (FCU)",
        "description": "Fan coil unit with fan, heating/cooling valves and room temperature sensing.",
        "system_type": "hvac",
        "default_prefix": "FCU-01",
        "equipment": [
            {"name_template": "{prefix}", "tag_template": "{prefix}",
             "equipment_type": "fcu", "description": "Fan coil unit"},
        ],
        "io_points": [
            {"tag_template": "{prefix}-RT", "name": "Room temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "Room temperature sensor"},
            {"tag_template": "{prefix}-FAN-STATUS", "name": "Fan status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 0, "description": "FCU fan run status"},
            {"tag_template": "{prefix}-FAN-CMD", "name": "Fan command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 0, "description": "FCU fan start/stop command"},
            {"tag_template": "{prefix}-FAN-SPD", "name": "Fan speed",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "FCU fan speed (3-speed / EC)"},
            {"tag_template": "{prefix}-HCV", "name": "Heating valve",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Heating coil valve"},
            {"tag_template": "{prefix}-CCV", "name": "Cooling valve",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Cooling coil valve"},
        ],
        "profiles": [
            {"name_template": "{prefix} room setpoint", "profile_type": "setpoint",
             "equipment_index": 0,
             "settings": {"room_temperature_c": 22.0, "deadband_c": 1.0}},
            {"name_template": "{prefix} operating schedule", "profile_type": "schedule",
             "equipment_index": 0,
             "settings": {"occupied": {"start": "07:00", "end": "19:00",
                                       "days": ["mon", "tue", "wed", "thu", "fri"]}}},
        ],
        "sequence_outline": (
            "1. On occupied schedule, start the fan; prove run status, otherwise alarm.\n"
            "2. Modulate the heating/cooling valves in sequence to maintain the room "
            "temperature setpoint.\n"
            "3. Fan speed follows demand (low/medium/high or EC modulation).\n"
            "4. On unoccupied schedule, stop the fan; restart on room temperature "
            "deviation beyond the setback band."
        ),
    },
    {
        "key": "vav",
        "name": "Variable Air Volume (VAV) box",
        "description": "VAV terminal with damper actuator, airflow sensor and optional reheat.",
        "system_type": "hvac",
        "default_prefix": "VAV-01",
        "equipment": [
            {"name_template": "{prefix}", "tag_template": "{prefix}",
             "equipment_type": "vav", "description": "VAV terminal unit"},
        ],
        "io_points": [
            {"tag_template": "{prefix}-RT", "name": "Zone temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "Zone temperature sensor"},
            {"tag_template": "{prefix}-FLOW", "name": "Airflow",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "l/s",
             "equipment_index": 0, "description": "VAV airflow sensor"},
            {"tag_template": "{prefix}-DAMPER", "name": "Damper position",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Damper actuator command"},
            {"tag_template": "{prefix}-REHEAT", "name": "Reheat valve",
             "point_type": "AO", "signal_type": "AO", "engineering_unit": "%",
             "equipment_index": 0, "description": "Reheat coil valve (if fitted)"},
        ],
        "profiles": [
            {"name_template": "{prefix} zone setpoint", "profile_type": "setpoint",
             "equipment_index": 0,
             "settings": {"zone_temperature_c": 22.0, "deadband_c": 1.0,
                          "min_airflow_l_s": 30, "max_airflow_l_s": 200}},
        ],
        "sequence_outline": (
            "1. Modulate the damper to maintain the zone temperature setpoint, between "
            "the minimum and maximum airflow limits.\n"
            "2. On heating demand, open the reheat valve only after the damper has "
            "reached its minimum airflow position.\n"
            "3. On unoccupied schedule, drive the damper to its unoccupied minimum."
        ),
    },
    {
        "key": "chiller_plant",
        "name": "Chiller plant",
        "description": "Chilled-water plant: chiller, chilled-water pumps, supply/return "
                       "temperature and flow sensing, with duty/standby sequencing.",
        "system_type": "chilled_water",
        "default_prefix": "CHW-01",
        "equipment": [
            {"name_template": "{prefix} Chiller", "tag_template": "{prefix}-CH",
             "equipment_type": "chiller", "description": "Water-cooled chiller"},
            {"name_template": "{prefix} Primary Pump", "tag_template": "{prefix}-P1",
             "equipment_type": "pump", "description": "Chilled-water primary pump"},
        ],
        "io_points": [
            {"tag_template": "{prefix}-CHWS-T", "name": "Chilled water supply temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "CHW supply temperature"},
            {"tag_template": "{prefix}-CHWR-T", "name": "Chilled water return temperature",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "°C",
             "equipment_index": 0, "description": "CHW return temperature"},
            {"tag_template": "{prefix}-CHW-FLOW", "name": "Chilled water flow",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "l/s",
             "equipment_index": 1, "description": "CHW flow meter"},
            {"tag_template": "{prefix}-CH-STATUS", "name": "Chiller status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 0, "description": "Chiller run status"},
            {"tag_template": "{prefix}-CH-CMD", "name": "Chiller command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 0, "description": "Chiller enable command"},
            {"tag_template": "{prefix}-CH-LOAD", "name": "Chiller load",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "%",
             "equipment_index": 0, "description": "Chiller load percentage"},
            {"tag_template": "{prefix}-P1-STATUS", "name": "Pump status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 1, "description": "Primary pump run status"},
            {"tag_template": "{prefix}-P1-CMD", "name": "Pump command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 1, "description": "Primary pump start/stop command"},
        ],
        "profiles": [
            {"name_template": "{prefix} CHW supply setpoint", "profile_type": "setpoint",
             "equipment_index": 0,
             "settings": {"chilled_water_supply_c": 7.0, "deadband_c": 0.5,
                          "reset_by_outdoor_air": True}},
            {"name_template": "{prefix} chiller staging", "profile_type": "operating_mode",
             "equipment_index": 0,
             "settings": {"modes": ["auto", "lead_only", "off"],
                          "staging": {"stage_up_load_pct": 85, "stage_down_load_pct": 40}}},
        ],
        "sequence_outline": (
            "1. On cooling demand, start the primary pump, prove flow, then enable the chiller.\n"
            "2. Modulate chiller capacity to maintain the chilled-water supply setpoint; "
            "reset the setpoint by outdoor air temperature where configured.\n"
            "3. Stage additional chillers up when load exceeds the stage-up threshold for "
            "the configured delay; stage down below the stage-down threshold.\n"
            "4. On pump failure, start the standby pump and raise an alarm.\n"
            "5. On loss of flow, stop the chiller and raise a critical alarm."
        ),
    },
    {
        "key": "pump_set",
        "name": "Pump set",
        "description": "Duty/standby pump set with run status, start/stop and differential "
                       "pressure sensing.",
        "system_type": "hvac",
        "default_prefix": "PUMP-01",
        "equipment": [
            {"name_template": "{prefix} Duty Pump", "tag_template": "{prefix}-P1",
             "equipment_type": "pump", "description": "Duty pump"},
            {"name_template": "{prefix} Standby Pump", "tag_template": "{prefix}-P2",
             "equipment_type": "pump", "description": "Standby pump"},
        ],
        "io_points": [
            {"tag_template": "{prefix}-P1-STATUS", "name": "Duty pump status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 0, "description": "Duty pump run status"},
            {"tag_template": "{prefix}-P1-CMD", "name": "Duty pump command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 0, "description": "Duty pump start/stop command"},
            {"tag_template": "{prefix}-P2-STATUS", "name": "Standby pump status",
             "point_type": "DI", "signal_type": "DI", "engineering_unit": None,
             "equipment_index": 1, "description": "Standby pump run status"},
            {"tag_template": "{prefix}-P2-CMD", "name": "Standby pump command",
             "point_type": "DO", "signal_type": "DO", "engineering_unit": None,
             "equipment_index": 1, "description": "Standby pump start/stop command"},
            {"tag_template": "{prefix}-DP", "name": "Differential pressure",
             "point_type": "AI", "signal_type": "AI", "engineering_unit": "kPa",
             "equipment_index": 0, "description": "Pump differential pressure"},
        ],
        "profiles": [
            {"name_template": "{prefix} duty/standby", "profile_type": "operating_mode",
             "equipment_index": 0,
             "settings": {"modes": ["auto", "duty_only", "standby_only", "off"],
                          "auto_changeover_hours": 168}},
        ],
        "sequence_outline": (
            "1. In auto, run the duty pump; prove run status, otherwise start the standby "
            "pump and raise an alarm.\n"
            "2. Rotate duty/standby on the configured changeover interval.\n"
            "3. On low differential pressure with a running pump, raise an alarm."
        ),
    },
]


def get_template(key: str) -> dict | None:
    for template in TEMPLATES:
        if template["key"] == key:
            return template
    return None


def template_list_view(template: dict) -> dict:
    """Public list shape (API §20): key, name, description, system_type,
    equipment, io_points, sequence_outline."""
    return {
        "key": template["key"],
        "name": template["name"],
        "description": template["description"],
        "system_type": template["system_type"],
        "equipment": template["equipment"],
        "io_points": template["io_points"],
        "sequence_outline": template["sequence_outline"],
    }
