(function (global) {
  "use strict";
  var root = global.LocatorAlgo = global.LocatorAlgo || {};

  /* x, y, r are float fields in 3D Vision: stored values round to single precision. */
  function Balls(x, y, r) {
    this.x = Math.fround(x);
    this.y = Math.fround(y);
    this.r = Math.fround(r);
    this.numTouchBalls = 0;
    this.angleAuxliary = 0;
    this.isNearWall = false;
    this.isGoodBal = false;
    this.xOffset = 0;
    this.yOffset = 0;
  }

  function BallOfFloat(X, Y, R) {
    if (arguments.length === 0) {
      this.CenterX = -1;
      this.CenterY = -1;
      this.Radius = -1;
    } else {
      this.CenterX = Math.fround(X);
      this.CenterY = Math.fround(Y);
      this.Radius = Math.fround(R);
    }
  }

  root.Balls = Balls;
  root.BallOfFloat = BallOfFloat;
})(typeof self !== "undefined" ? self : window);
