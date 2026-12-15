model LafertReclose
  import SI = Modelica.Units.SI;
  constant Real pi = Modelica.Constants.pi;
  parameter SI.Angle gridPhase = 0;
  parameter SI.AngularVelocity speed0 = 0;
  parameter SI.MagneticFlux fluxAlpha0 = 0 "Stator flux linkage at closure";
  parameter SI.MagneticFlux fluxBeta0 = 0;

  Modelica.Electrical.Polyphase.Sources.SineVoltage source(
    V=fill(400*sqrt(2/3), 3), f=fill(50, 3),
    phase={gridPhase+pi/3, gridPhase-pi/3, gridPhase-pi});
  Modelica.Electrical.Polyphase.Basic.Star star;
  Modelica.Electrical.Analog.Basic.Ground ground;
  Modelica.Electrical.Machines.Utilities.TerminalBox delta(terminalConnection="D");
  Modelica.Electrical.Machines.BasicMachines.InductionMachines.IM_SquirrelCage motor(
    p=1, fsNominal=50, Rs=2.2, Rr=2.04, Lm=0.4775,
    Lssigma=0.0102, Lrsigma=0.0102, Jr=0.00858,
    alpha20s=0, alpha20r=0, frictionParameters(PRef=0),
    statorCoreParameters(PRef=0), strayLoadParameters(PRef=0),
    phiMechanical(start=0, fixed=true), wMechanical(start=speed0, fixed=true));
  Modelica.Mechanics.Rotational.Components.Inertia inertia(J=0.01);
  Modelica.Mechanics.Rotational.Sources.QuadraticSpeedDependentTorque pump(
    w_nominal=305.7817, tau_nominal=-17.9867, TorqueDirection=false);

  output SI.Current line1 = -source.plug_p.pin[1].i;
  output SI.Current line2 = -source.plug_p.pin[2].i;
  output SI.Current line3 = -source.plug_p.pin[3].i;
  output Real rpm = motor.wMechanical*60/(2*pi);
  output SI.Torque torque = motor.tauElectrical;
  output SI.Voltage voltage12 = source.plug_p.pin[1].v - source.plug_p.pin[2].v;
  output SI.MagneticFlux statorFluxAlpha = motor.airGap.psi_ms[1] + motor.Lssigma*motor.airGap.i_ss[1];
  output SI.MagneticFlux statorFluxBeta = motor.airGap.psi_ms[2] + motor.Lssigma*motor.airGap.i_ss[2];
  output SI.MagneticFlux rotorFluxAlpha = motor.airGap.psi_ms[1] + motor.Lrsigma*motor.airGap.i_rs[1];
  output SI.MagneticFlux rotorFluxBeta = motor.airGap.psi_ms[2] + motor.Lrsigma*motor.airGap.i_rs[2];

initial equation
  motor.is = zeros(3);
  motor.ir = {fluxAlpha0, fluxBeta0}/motor.Lm;

equation
  connect(source.plug_n, star.plug_p);
  connect(star.pin_n, ground.p);
  connect(source.plug_p, delta.plugSupply);
  connect(delta.plug_sp, motor.plug_sp);
  connect(delta.plug_sn, motor.plug_sn);
  connect(motor.flange, inertia.flange_a);
  connect(inertia.flange_b, pump.flange);
  annotation(uses(Modelica(version="4.1.0")));
end LafertReclose;
